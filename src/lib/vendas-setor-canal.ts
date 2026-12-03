import { z } from "zod";
import type { Database, Produto, Restaurante } from "./types";
import { classificadorProdutoSetor } from "./classificar-produto-setor";
import {
  faturamentoAnotai, inicioSalaoAnotai, pedidosRealizadosNoCanal,
  vendaAnotaiMensalSchema, type TotaisAnotai, type VendaAnotaiMensal,
} from "./vendas-anotai";

const canais = ["delivery", "retirada", "salao"] as const;
const canalSchema = z.enum(canais);
const dataSchema = z.iso.date();
export type CanalVenda = z.infer<typeof canalSchema>;

const linhaSchema = z.strictObject({
  restaurante_id: z.string().min(1),
  canal: canalSchema,
  subtotal: z.number().int().nonnegative(),
  pedidos: z.number().int().positive().optional(),
});

export const vendaSetorCanalMensalSchema = z.strictObject({
  competencia: z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/),
  periodoAte: dataSchema.optional(),
  desatualizada: z.boolean().optional(),
  linhas: z.array(linhaSchema),
}).refine(
  (venda) => !venda.periodoAte || venda.periodoAte.startsWith(venda.competencia + "-"),
  "A data final deve pertencer à competência.",
).refine(
  ({ linhas }) => new Set(linhas.map(({ restaurante_id, canal }) => JSON.stringify([restaurante_id, canal]))).size === linhas.length,
  "Existe mais de um valor para o mesmo setor e canal.",
).refine(
  ({ linhas }) => Number.isSafeInteger(linhas.reduce((soma, { subtotal }) => soma + subtotal, 0)),
  "A soma dos valores em centavos excede o limite aceito.",
);

export type VendaSetorCanalMensal = z.infer<typeof vendaSetorCanalMensalSchema>;

export const vendasSetoresCanaisSchema = z.array(vendaSetorCanalMensalSchema).refine(
  (meses) => new Set(meses.map(({ competencia }) => competencia)).size === meses.length,
  "Existe mais de uma matriz de faturamento para a mesma competência.",
);

export const LIMITE_CSV_VENDAS = 10 * 1024 * 1024;
const MAX_REGISTROS = 50_000;

type LinhaCsv = { numero: number; campos: string[] };

function normalizar(valor: string) {
  return valor.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function lerCsv(texto: string, arquivo: string) {
  if (texto.length > LIMITE_CSV_VENDAS)
    throw new Error(`${arquivo}: limite de 10 MB por arquivo.`);
  const fonte = texto.replace(/^\uFEFF/u, "");
  const primeiraLinha = fonte.trimStart().match(/^[^\r\n]*/u)?.[0] ?? "";
  const separador = primeiraLinha.includes(";") ? ";" : ",";
  const linhas: LinhaCsv[] = [];
  let campos: string[] = [];
  let campo = "";
  let aberto = false;
  let fechouAspas = false;
  let linha = 1;
  let inicioRegistro = 1;

  function concluirCampo() {
    campos.push(campo.trim());
    campo = "";
    fechouAspas = false;
  }

  function concluirRegistro() {
    concluirCampo();
    if (campos.some(Boolean) || campos.length > 1) {
      linhas.push({ numero: inicioRegistro, campos });
      if (linhas.length > MAX_REGISTROS + 1)
        throw new Error(`${arquivo}: limite de ${MAX_REGISTROS.toLocaleString("pt-BR")} registros por arquivo.`);
    }
    campos = [];
  }

  for (let i = 0; i < fonte.length; i++) {
    const caractere = fonte[i];
    const quebra = caractere === "\r" || caractere === "\n";
    if (aberto) {
      if (caractere === '"') {
        if (fonte[i + 1] === '"') {
          campo += '"';
          i++;
        } else {
          aberto = false;
          fechouAspas = true;
        }
      } else {
        campo += caractere;
        if (caractere === "\n" || (caractere === "\r" && fonte[i + 1] !== "\n")) linha++;
      }
    } else if (caractere === separador) {
      concluirCampo();
    } else if (quebra) {
      concluirRegistro();
      if (caractere === "\r" && fonte[i + 1] === "\n") i++;
      inicioRegistro = ++linha;
    } else if (caractere === '"' && !campo.trim() && !fechouAspas) {
      campo = "";
      aberto = true;
    } else if ((fechouAspas && caractere.trim()) || caractere === '"') {
      throw new Error(`${arquivo}, linha ${linha}: aspas inválidas no CSV.`);
    } else if (!fechouAspas) {
      campo += caractere;
    }
  }
  if (aberto) throw new Error(`${arquivo}, linha ${inicioRegistro}: feche as aspas do campo.`);
  concluirRegistro();
  const [cabecalho, ...registros] = linhas;
  if (!cabecalho) throw new Error(`${arquivo}: o arquivo está vazio.`);
  const nomes = cabecalho.campos.map(normalizar);
  if (nomes.some((nome) => !nome) || new Set(nomes).size !== nomes.length)
    throw new Error(`${arquivo}: o cabeçalho contém colunas sem nome ou duplicadas.`);
  for (const registro of registros)
    if (registro.campos.length !== nomes.length)
      throw new Error(`${arquivo}, linha ${registro.numero}: a quantidade de campos difere do cabeçalho.`);
  return { nomes, registros };
}

function coluna(nomes: string[], nome: string, arquivo: string) {
  const indice = nomes.indexOf(normalizar(nome));
  if (indice === -1) throw new Error(`${arquivo}: falta a coluna “${nome}”.`);
  return indice;
}

function diaPedido(data: string, local: string) {
  const partes = /^(\d{2})\/(\d{2})\/(\d{4})$/u.exec(data);
  const dia = partes ? `${partes[3]}-${partes[2]}-${partes[1]}` : data;
  if (!dataSchema.safeParse(dia).success)
    throw new Error(`${local}: use uma data válida em DD/MM/AAAA ou AAAA-MM-DD.`);
  return dia;
}

function chavePedido(numero: string, data: string, referencia: Pick<VendaAnotaiMensal, "competencia" | "periodoAte">, local: string) {
  if (!numero) throw new Error(`${local}: informe o número do pedido.`);
  const dia = diaPedido(data, local);
  if (!dia.startsWith(referencia.competencia + "-") || (referencia.periodoAte && dia > referencia.periodoAte))
    throw new Error(`${local}: o pedido está fora do período importado no Anotaí.`);
  return JSON.stringify([numero, dia]);
}

function paraCentavos(texto: string, local: string) {
  const reais = texto.replace(/^R\$\s*/u, "");
  const brasileiro = /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/u.test(reais);
  const normal = brasileiro ? reais.replaceAll(".", "").replace(",", ".") : reais;
  if (!/^\d+(?:\.\d{1,2})?$/u.test(normal))
    throw new Error(`${local}: informe um valor em reais com até duas casas decimais.`);
  const [parteInteira, decimal = ""] = normal.split(".");
  const centavos = Number(parteInteira) * 100 + Number(decimal.padEnd(2, "0"));
  if (!Number.isSafeInteger(centavos)) throw new Error(`${local}: valor acima do limite aceito.`);
  return centavos;
}

export { lerCsv as lerArquivoCsv, coluna as indiceColunaCsv, diaPedido as dataCsv, paraCentavos as centavosCsv };

function modalidade(valor: string, local: string): CanalVenda {
  const nome = normalizar(valor);
  if (nome === "retirado no estabelecimento") return "retirada";
  if (nome === "consumido no estabelecimento") return "salao";
  const resultado = canalSchema.safeParse(nome);
  if (!resultado.success) throw new Error(`${local}: informe Delivery, Retirada ou Salão.`);
  return resultado.data;
}

type PedidoParaSomar = { dia: string; canal: CanalVenda; subtotal: number; frete?: number };

function totaisVazios(): VendaAnotaiMensal["canais"] {
  const zero = (): TotaisAnotai => ({ pedidos: 0, subtotal: 0, frete: 0, total: 0 });
  return { delivery: zero(), retirada: zero(), salao: zero() };
}

function somarPedido(totais: VendaAnotaiMensal["canais"], pedido: PedidoParaSomar) {
  const canal = totais[pedido.canal];
  canal.pedidos++;
  canal.subtotal += pedido.subtotal;
  canal.frete += pedido.frete ?? 0;
  canal.total = canal.subtotal + canal.frete;
}

// Histórico antigo guarda os totais pagos, sem os IDs dos pedidos. Só se
// reaproveita um prefixo que feche por canal com a contagem e os valores pagos.
function expiradosContabilizados<T extends PedidoParaSomar>(
  pedidos: T[],
  esperado: VendaAnotaiMensal["expiradosPorCanal"],
  conferirFrete = false,
): T[] {
  if (!esperado || canais.every((canal) => esperado[canal].pedidos === 0)) return [];
  const porData = pedidos.slice().sort((a, b) => a.dia.localeCompare(b.dia));
  const total = totaisVazios();
  for (const [i, pedido] of porData.entries()) {
    somarPedido(total, pedido);
    if (porData[i + 1]?.dia === pedido.dia) continue;
    if (canais.every((canal) => total[canal].pedidos === esperado[canal].pedidos &&
      total[canal].subtotal === esperado[canal].subtotal &&
      (!conferirFrete || total[canal].frete === esperado[canal].frete))) {
      return porData.slice(0, i + 1);
    }
  }
  throw new Error("O CSV precisa incluir os pedidos expirados já contabilizados no mês, com seus valores originais.");
}

export function lerVendasRealizadasAnotai(
  pedidosCsv: string,
  competencia: string,
  mesEncerrado: boolean,
  anterior?: VendaAnotaiMensal,
) {
  const { nomes, registros } = lerCsv(pedidosCsv, "Pedidos");
  const numero = coluna(nomes, "Número do Pedido", "Pedidos");
  const data = coluna(nomes, "Data", "Pedidos");
  const canal = coluna(nomes, "Retirada", "Pedidos");
  const subtotal = coluna(nomes, "Subtotal (Total - Valor do frete)", "Pedidos");
  const frete = coluna(nomes, "Valor do frete", "Pedidos");
  const total = coluna(nomes, "Valor total", "Pedidos");
  const status = coluna(nomes, "Status", "Pedidos");
  const finalizados = totaisVazios();
  const expirados: PedidoParaSomar[] = [];
  const vistos = new Set<string>();
  let primeiraDataSalao: string | undefined;
  let ultimaData = "";
  let abertos = 0;
  for (const { numero: linha, campos } of registros) {
    const local = `Pedidos, linha ${linha}`;
    const dia = diaPedido(campos[data], local);
    const chave = chavePedido(campos[numero], dia, { competencia }, local);
    if (dia > ultimaData) ultimaData = dia;
    const situacao = normalizar(campos[status]);
    if (situacao === "cancelado" || situacao === "rejeitado") continue;
    if (situacao !== "finalizado" && situacao !== "pedido online expirado") {
      abertos++;
      continue;
    }
    if (vistos.has(chave)) throw new Error(`${local}: número e data de pedido repetidos.`);
    vistos.add(chave);
    const pedido = {
      dia, canal: modalidade(campos[canal], local),
      subtotal: paraCentavos(campos[subtotal], local), frete: paraCentavos(campos[frete], local),
    };
    if (pedido.subtotal + pedido.frete !== paraCentavos(campos[total], local))
      throw new Error(`${local}: subtotal e frete não fecham com o valor total.`);
    if (situacao === "pedido online expirado") {
      expirados.push(pedido);
    } else {
      somarPedido(finalizados, pedido);
      if (pedido.canal === "salao" && (!primeiraDataSalao || dia < primeiraDataSalao)) primeiraDataSalao = dia;
    }
  }
  if (!ultimaData) throw new Error("O arquivo de pedidos não contém registros.");
  if (mesEncerrado && abertos) throw new Error("Ainda há pedidos em aberto. Importe como parcial ou exporte novamente após o fechamento.");
  if (!mesEncerrado && anterior && (!anterior.periodoAte || ultimaData < anterior.periodoAte))
    throw new Error("O arquivo parcial tem uma data de corte anterior ao relatório salvo.");
  const pagos = expiradosContabilizados(expirados, anterior?.expiradosPorCanal, true);
  const expiradosPorCanal = totaisVazios();
  pagos.forEach((pedido) => somarPedido(expiradosPorCanal, pedido));
  const salaoDesde = [anterior?.salaoDesde, primeiraDataSalao].filter(Boolean).sort()[0];
  const venda = vendaAnotaiMensalSchema.parse({
    competencia, canais: finalizados, pedidosExportados: registros.length,
    ...(pagos.length > 0 && { expiradosPorCanal }),
    ...(salaoDesde && { salaoDesde }),
    ...(!mesEncerrado && { periodoAte: ultimaData }),
  });
  return { venda, abertos, expiradosPendentes: expirados.length - pagos.length };
}

export function registrarVendasRealizadasAnotai(db: Database, venda: VendaAnotaiMensal) {
  const anterior = db.vendasAnotai?.find((item) => item.competencia === venda.competencia);
  const outrasVendas = (db.vendasAnotai ?? []).filter((item) => item.competencia !== venda.competencia);
  db.vendasAnotai = [...outrasVendas, venda].sort((a, b) => a.competencia.localeCompare(b.competencia));
  const consolidado = faturamentoAnotai(venda, inicioSalaoAnotai(db.vendasAnotai));
  const outrosTotais = (db.faturamentosConsolidados ?? []).filter((item) => item.competencia !== venda.competencia);
  db.faturamentosConsolidados = [...outrosTotais, consolidado].sort((a, b) => a.competencia.localeCompare(b.competencia));
  const matriz = db.vendasSetorCanal?.find((item) => item.competencia === venda.competencia);
  if (matriz && !matriz.desatualizada) {
    const mudou = !anterior || anterior.periodoAte !== venda.periodoAte || canais.some((canal) => {
      const antes = pedidosRealizadosNoCanal(anterior, canal);
      const depois = pedidosRealizadosNoCanal(venda, canal);
      return antes.subtotal !== depois.subtotal || antes.pedidos !== depois.pedidos;
    });
    if (mudou) matriz.desatualizada = true;
  }
}

function lerPedidos(pedidosCsv: string, referencia: VendaAnotaiMensal) {
  const { nomes, registros } = lerCsv(pedidosCsv, "Pedidos");
  const anotai = nomes.includes("numero do pedido");
  const numero = coluna(nomes, anotai ? "Número do Pedido" : "pedido", "Pedidos");
  const data = coluna(nomes, "data", "Pedidos");
  const canal = coluna(nomes, anotai ? "Retirada" : "canal", "Pedidos");
  const subtotal = coluna(nomes, anotai ? "Subtotal (Total - Valor do frete)" : "subtotal_sem_frete", "Pedidos");
  const status = anotai ? coluna(nomes, "Status", "Pedidos") : undefined;
  const pedidos = new Map<string, { linha: number; canal: CanalVenda; subtotal: number; somaItens: number; temItens: boolean }>();
  const totais = {
    delivery: { pedidos: 0, subtotal: 0 },
    retirada: { pedidos: 0, subtotal: 0 },
    salao: { pedidos: 0, subtotal: 0 },
  };
  const expirados: (PedidoParaSomar & { chave: string; linha: number })[] = [];
  function adicionar(chave: string, linha: number, canal: CanalVenda, subtotal: number) {
    if (pedidos.has(chave)) throw new Error(`Pedidos, linha ${linha}: número e data de pedido repetidos.`);
    totais[canal].pedidos++;
    totais[canal].subtotal += subtotal;
    pedidos.set(chave, { linha, canal, subtotal, somaItens: 0, temItens: false });
  }
  for (const registro of registros) {
    const { numero: linha, campos } = registro;
    const situacao = status === undefined ? "finalizado" : normalizar(campos[status]);
    if (situacao !== "finalizado" && !(referencia.expiradosPorCanal && situacao === "pedido online expirado")) continue;
    const local = `Pedidos, linha ${linha}`;
    const dia = diaPedido(campos[data], local);
    const chave = chavePedido(campos[numero], dia, referencia, local);
    const tipo = modalidade(campos[canal], local);
    const valor = paraCentavos(campos[subtotal], local);
    if (situacao === "pedido online expirado") expirados.push({ dia, chave, linha, canal: tipo, subtotal: valor });
    else adicionar(chave, linha, tipo, valor);
  }
  if (status !== undefined)
    for (const p of expiradosContabilizados(expirados, referencia.expiradosPorCanal))
      adicionar(p.chave, p.linha, p.canal, p.subtotal);
  for (const canal of canais) {
    const esperado = pedidosRealizadosNoCanal(referencia, canal);
    if (totais[canal].pedidos !== esperado.pedidos || totais[canal].subtotal !== esperado.subtotal)
      throw new Error(`Pedidos: a quantidade ou o subtotal de ${canal === "salao" ? "salão" : canal} diverge do Anotaí para o período.`);
  }
  return pedidos;
}

export function importarVendasSetorCanal({ pedidosCsv, itensCsv, setores, referencia, produtos = [] }: {
  pedidosCsv: string;
  itensCsv: string;
  setores: readonly Pick<Restaurante, "id" | "nome">[];
  referencia: VendaAnotaiMensal;
  produtos?: readonly Pick<Produto, "nome" | "restaurante_id">[];
}): VendaSetorCanalMensal {
  vendaAnotaiMensalSchema.parse(referencia);
  const pedidos = lerPedidos(pedidosCsv, referencia);
  const { nomes, registros } = lerCsv(itensCsv, "Itens");
  const numero = coluna(nomes, "pedido", "Itens");
  const data = coluna(nomes, "data", "Itens");
  const setor = nomes.indexOf("setor");
  const produto = nomes.indexOf("produto");
  if (setor < 0 && produto < 0) throw new Error('Itens: informe a coluna “produto” ou “setor”.');
  const classificar = classificadorProdutoSetor(produtos, setores);
  const setoresPorId = new Map(setores.map((s) => [s.id, s]));
  const setoresPorNome = new Map<string, string[]>();
  for (const s of setores) {
    const ids = setoresPorNome.get(s.nome) ?? [];
    ids.push(s.id);
    setoresPorNome.set(s.nome, ids);
  }
  const valor = coluna(nomes, "valor_liquido", "Itens");
  const linhas = new Map<string, { venda: z.infer<typeof linhaSchema>; pedidos: Set<string> }>();

  for (const registro of registros) {
    const { numero: linha, campos } = registro;
    const local = `Itens, linha ${linha}`;
    const chave = chavePedido(campos[numero], campos[data], referencia, local);
    const pedido = pedidos.get(chave);
    if (!pedido) throw new Error(`${local}: pedido sem correspondência entre os pedidos contabilizados.`);
    const textoSetor = setor >= 0 ? campos[setor] : "";
    const textoProduto = produto >= 0 ? campos[produto] : "";
    const correspondencias = setoresPorNome.get(textoSetor) ?? [];
    const setorDeclarado = setoresPorId.get(textoSetor)?.id ?? (correspondencias.length === 1 ? correspondencias[0] : undefined);
    if (textoSetor && !setorDeclarado)
      throw new Error(`${local}: use o ID ou o nome exato de um setor cadastrado.`);
    let setorId = setorDeclarado;
    if (textoProduto) {
      const classificacao = classificar(textoProduto);
      if ("motivo" in classificacao)
        throw new Error(`${local}: produto “${textoProduto.slice(0, 100)}” ${classificacao.motivo}. Confira o catálogo antes de importar.`);
      if (setorDeclarado && setorDeclarado !== classificacao.setor)
        throw new Error(`${local}: o setor informado diverge do setor do produto no catálogo.`);
      setorId = classificacao.setor;
    }
    if (!setorId) throw new Error(`${local}: informe um produto ou setor cadastrado.`);
    const centavos = paraCentavos(campos[valor], local);
    pedido.temItens = true;
    pedido.somaItens += centavos;
    if (pedido.somaItens > pedido.subtotal)
      throw new Error(`${local}: os itens ultrapassam o subtotal do pedido sem frete.`);
    const chaveLinha = JSON.stringify([setorId, pedido.canal]);
    const atual = linhas.get(chaveLinha);
    if (atual) {
      atual.venda.subtotal += centavos;
      atual.pedidos.add(chave);
    } else {
      linhas.set(chaveLinha, {
        venda: { restaurante_id: setorId, canal: pedido.canal, subtotal: centavos },
        pedidos: new Set([chave]),
      });
    }
  }

  for (const pedido of pedidos.values())
    if (!pedido.temItens || pedido.somaItens !== pedido.subtotal)
      throw new Error(`Pedidos, linha ${pedido.linha}: confira se todos os itens somam o subtotal sem frete.`);

  return vendaSetorCanalMensalSchema.parse({
    competencia: referencia.competencia,
    ...(referencia.periodoAte ? { periodoAte: referencia.periodoAte } : {}),
    linhas: [...linhas.values()].map(({ venda, pedidos }) => ({ ...venda, pedidos: pedidos.size })),
  });
}
