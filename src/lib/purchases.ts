import { insumoArquivado } from "./insumos";
import { validarNota } from "./purchase-validation";
import { preservarUnidadesDeFicha } from "./dna";
import { insumosMes } from "./v2";
import { z } from "zod";
import type { Database, Insumo, Unidade } from "./types";
import Decimal from "decimal.js";
import { numeroBR } from "./purchase-numbers";
import { dataAtualCaixa, LIMITE_CENTAVOS_CAIXA, type MovimentoCaixa } from "./fluxo-caixa";
const numero = z.preprocess((v) => {
  try {
    return numeroBR(v);
  } catch {
    return v;
  }
}, z.number().nonnegative().max(1e10));
const unidadeSchema = z.enum(["kg", "g", "L", "ml", "un"]);
export const linhaSchema = z.object({
  nome: z.string().min(1).max(500),
  quantidade: numero.refine((v) => v > 0 && v <= 1e9),
  unidade: unidadeSchema,
  valorUnitario: numero,
  total: numero,
  codigo: z.string().max(500).optional(),
  unidadeComercial: z.string().max(30).optional(),
  conteudo: numero.refine((v) => v > 0).optional(),
  unidadesPorEmbalagem: numero.refine((v) => Number.isSafeInteger(v) && v > 0).optional(),
  conversaoPendente: z.boolean().optional(),
  descontoItem: numero.optional(),
  originais: z.record(z.string(), z.string().nullable()).optional(),
  insumo_id: z.string().optional(),
  ignorar: z.boolean().optional(),
});
const compraBaseSchema = z.object({
  id: z.string().min(1),
  restaurante_id: z.string().min(1),
  fornecedor: z.string().min(1).max(500),
  data: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(
      (v) =>
        !Number.isNaN(Date.parse(v)) &&
        new Date(v).toISOString().slice(0, 10) === v,
      "Data inválida",
    ),
  desconto: numero.optional(),
  frete: numero.optional(),
  outrasDespesas: numero.optional(),
  totalProdutos: numero.optional(),
  totalNota: numero.optional(),
  chave: z.string().max(60).optional(),
  emitente: z.string().max(30).optional(),
  originais: z.record(z.string(), z.string().nullable()).optional(),
  itens: z.array(linhaSchema).max(300),
});
export const compraSchema = compraBaseSchema.extend({ itens: z.array(linhaSchema).min(1).max(300) });
export const compraRegistradaSchema = compraBaseSchema.refine(
  (compra) => compra.originais?.registro === "resumo-documento"
    ? compra.itens.length === 0 && compra.totalNota !== undefined && Boolean(compra.originais.numeroDocumento?.trim())
    : compra.itens.length > 0,
  "Informe os itens da compra ou o número e o total do documento no registro resumido.",
);
// Extração e revisão usam reais; somente a confirmação converte em centavos.
export type Compra = z.infer<typeof compraSchema>;

export function chaveFiscal(compra: Pick<Compra, "chave" | "originais">) {
  return [compra.chave, compra.originais?.chave]
    .map((chave) => chave?.trim().replace(/^NFe/i, "").replace(/[ .-]/g, ""))
    .find((chave) => chave !== undefined && /^\d{44}$/.test(chave));
}

function resumoDaMesmaNota(resumo: Compra, nota: Compra, chave: string) {
  if (resumo.originais?.registro !== "resumo-documento" ||
      resumo.data !== nota.data || resumo.restaurante_id !== nota.restaurante_id) return false;
  const modelo = chave.slice(20, 22);
  const tipo = normalizar(resumo.originais.tipo ?? "").replace(/-/g, "");
  const numeroDocumento = resumo.originais.numeroDocumento?.trim();
  const serie = resumo.originais.serie?.trim();
  if (!((tipo === "NFE" && modelo === "55") || (tipo === "NFCE" && modelo === "65")) ||
      !numeroDocumento || !/^\d+$/.test(numeroDocumento) ||
      Number(numeroDocumento) !== Number(chave.slice(25, 34)) ||
      (serie && (!/^\d+$/.test(serie) || Number(serie) !== Number(chave.slice(22, 25)))) ||
      resumo.totalNota !== nota.totalNota) return false;
  const emitente = resumo.emitente?.replace(/\D/g, "");
  return emitente ? emitente === chave.slice(6, 20) :
    normalizar(resumo.fornecedor) === normalizar(nota.fornecedor);
}
export function sugerirInsumo(db: Database, operacao: string, nome: string) {
  const normal = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, "")
      .trim();
  const n = normal(nome);
  const ativos = db.insumos.filter(
    (i) => i.restaurante_id === operacao && !insumoArquivado(i),
  );
  return (
    ativos.find((i) => normal(i.nome) === n)?.id ??
    ativos.find((i) => {
      const nomeAtivo = normal(i.nome);
      return n.length > 3 && nomeAtivo.length > 0 &&
        (` ${nomeAtivo} `.includes(` ${n} `) || ` ${n} `.includes(` ${nomeAtivo} `));
    })?.id
  );
}
export function confirmarCompra(
  db: Database,
  input: Compra,
  conferido = false,
  vencimento?: string,
) {
  const compra = compraSchema.parse(input);
  if (
    !db.restaurantes.some(
      (r) => r.id === compra.restaurante_id && !r.grupo && r.id !== "a-vila",
    )
  )
    throw new Error("Operação inválida");
  const chave = chaveFiscal(compra);
  if (db.compras?.some((c) => c.id === compra.id ||
      (chave && (chaveFiscal(c) === chave || resumoDaMesmaNota(c, compra, chave)))))
    throw new Error("Compra já confirmada");
  if (compra.itens.every((i) => i.ignorar))
    throw new Error("Selecione pelo menos um item");
  if (!conferido && !validarNota(compra).valido)
    throw new Error("Confira as divergências aritméticas das linhas da nota");
  const conta = vencimento ? contaDaCompra(compra, vencimento) : undefined;
  const mes = compra.data.slice(0, 7);
  const insumosNoMes = new Map(insumosMes(db, mes).map((i) => [i.id, i]));
  // Validate all rows and calculate their snapshots before changing any records.
  const atualizacoes = compra.itens.filter((linha) => !linha.ignorar).map((linha) => {
    if (linha.conversaoPendente)
      throw new Error("Revise o conteúdo da embalagem: " + linha.nome);
    const insumo = linha.insumo_id ? insumosNoMes.get(linha.insumo_id) : undefined;
    if (linha.insumo_id && (!insumo || insumo.restaurante_id !== compra.restaurante_id || insumoArquivado(insumo)))
      throw new Error("Insumo de outra operação, arquivado ou inexistente");
    const unidades = unidadesDaEmbalagem(db, mes, linha, insumo);
    if (unidades !== undefined) linha.unidadesPorEmbalagem = unidades;
    const competencias = Object.keys(insumo?.historicoPrecos ?? {});
    const rendimento = insumo && (!competencias.length || competencias.some((competencia) => competencia <= mes))
      ? insumo.rendimento
      : 100;
    return { linha, custo: snapshotCusto(linha), anterior: insumo, rendimento };
  });
  for (const { linha, custo, anterior, rendimento } of atualizacoes) {
    let insumo = db.insumos.find(
      (i) =>
        i.id === linha.insumo_id && i.restaurante_id === compra.restaurante_id,
    );
    if (linha.insumo_id && !insumo)
      throw new Error("Insumo de outra operação, arquivado ou inexistente");
    if (!insumo) {
      insumo = {
        id: crypto.randomUUID(),
        restaurante_id: compra.restaurante_id,
        nome: linha.nome,
        unidade: linha.unidade as Unidade,
        quantidade: custo.quantidade,
        preco: custo.preco,
        rendimento: 100,
        historicoPrecos: {},
      };
      db.insumos.push(insumo);
      linha.insumo_id = insumo.id;
    }
    if (anterior) preservarUnidadesDeFicha(db, anterior, linha.unidade);
    // O preço vem exclusivamente de vUnCom; totais e despesas são informativos.
    const h = {
      preco: custo.preco,
      quantidade: custo.quantidade,
      unidade: linha.unidade,
      unidadesNaCompra: custo.unidadesNaCompra,
      rendimento,
      precoPendente: false,
    };
    if (linha.unidadeComercial) {
      const key = chaveConversao(compra, linha);
      const chaveAntiga = chaveConversao(compra, { ...linha, unidadeComercial: undefined });
      for (const outro of db.insumos.filter(
        (i) =>
          i.restaurante_id === compra.restaurante_id && i.id !== insumo!.id,
      ))
        if (outro.conversoes)
          outro.conversoes = outro.conversoes.filter((c) => c.chave !== key && c.chave !== chaveAntiga);
      insumo.conversoes ??= [];
      insumo.conversoes = insumo.conversoes.filter((c) => c.chave !== key && c.chave !== chaveAntiga);
      insumo.conversoes.push({
        chave: key,
        conteudo: linha.conteudo ?? 1,
        unidade: linha.unidade,
      });
    }
    insumo.historicoPrecos ??= {
      "0000-01": {
        preco: insumo.preco,
        quantidade: insumo.quantidade,
        unidadesNaCompra: insumo.unidadesNaCompra,
        unidade: insumo.unidade,
        rendimento: insumo.rendimento,
        precoPendente: insumo.precoPendente,
      },
    };
    insumo.historicoPrecos[mes] = h;
    const latest = Object.keys(insumo.historicoPrecos).sort().at(-1);
    if (latest === mes) {
      Object.assign(insumo, h);
    }
  }
  db.compras ??= [];
  db.compras.push(compra);
  if (conta) (db.movimentosCaixa ??= []).push(conta);
}

function dadosContaCompra(compra: Compra): Omit<MovimentoCaixa, "data" | "situacao" | "vencimento"> {
  const valorCentavos = new Decimal(resumoCompra(compra).total)
    .times(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
  if (!Number.isSafeInteger(valorCentavos) ||
      valorCentavos <= 0 || valorCentavos > LIMITE_CENTAVOS_CAIXA)
    throw new Error("Informe um total de compra positivo dentro do limite do caixa.");
  return {
    id: crypto.randomUUID(),
    restaurante_id: compra.restaurante_id,
    compra_id: compra.id,
    descricao: `Compra de ${compra.fornecedor.trim()}`.slice(0, 180).trimEnd(),
    tipo: "saida",
    categoria: "Fornecedores",
    valorCentavos,
  };
}

function contaDaCompra(compra: Compra, vencimento: string): MovimentoCaixa {
  validarVencimento(vencimento);
  return { ...dadosContaCompra(compra), data: vencimento, vencimento, situacao: "previsto" };
}

function validarVencimento(vencimento: string) {
  if (!z.iso.date().safeParse(vencimento).success)
    throw new Error("Informe uma data de vencimento válida.");
}

export function alterarVencimentoCompra(
  db: Database,
  compraId: string,
  vencimento?: string,
) {
  const compra = db.compras?.find((item) => item.id === compraId);
  if (!compra) throw new Error("Compra não encontrada.");
  const atual = db.movimentosCaixa?.find((item) => item.compra_id === compraId);
  if (atual?.situacao === "realizado")
    throw new Error("Esta conta já foi paga. A baixa permanece no fluxo de caixa.");
  if (!vencimento) {
    if (atual) db.movimentosCaixa = db.movimentosCaixa!.filter((item) => item.id !== atual.id);
    return;
  }
  if (atual) {
    validarVencimento(vencimento);
    atual.data = vencimento;
    atual.vencimento = vencimento;
    return;
  }
  const conta = contaDaCompra(compra, vencimento);
  (db.movimentosCaixa ??= []).push(conta);
}

export function registrarPagamentoCompra(
  db: Database,
  compraId: string,
  data: string,
  hoje = dataAtualCaixa(),
) {
  const compra = db.compras?.find((item) => item.id === compraId);
  if (!compra) throw new Error("Compra não encontrada.");
  if (!z.iso.date().safeParse(data).success || data > hoje)
    throw new Error("Informe uma data de pagamento válida até hoje.");
  const atual = db.movimentosCaixa?.find((item) => item.compra_id === compraId);
  if (atual?.situacao === "realizado") {
    if (atual.data === data) return;
    throw new Error("Esta compra já tem um pagamento no fluxo de caixa.");
  }
  if (atual) {
    atual.data = data;
    atual.situacao = "realizado";
    return;
  }
  (db.movimentosCaixa ??= []).push({ ...dadosContaCompra(compra), data, situacao: "realizado" });
}

const normalizar = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
export function chaveConversao(
  nota: Pick<Compra, "fornecedor" | "emitente">,
  linha: Pick<Compra["itens"][number], "codigo" | "nome" | "unidadeComercial">,
) {
  const comercial = normalizar(linha.unidadeComercial ?? "");
  return JSON.stringify([
    nota.emitente?.replace(/\D/g, "") || normalizar(nota.fornecedor),
    linha.codigo ? "codigo" : "descricao",
    normalizar(linha.codigo || linha.nome),
    ...(comercial ? [comercial] : []),
  ]);
}
export function extrairEmbalagem(
  descricao: string,
  comercial: string,
): { conteudo: number; unidade: Unidade; conversaoPendente: boolean } {
  const s = normalizar(descricao);
  const comercialNormal = comercial.trim().toUpperCase();
  if (["KG", "G", "L", "ML"].includes(comercialNormal))
    return {
      conteudo: 1,
      unidade: (
        { KG: "kg", G: "g", L: "L", ML: "ml" } as Record<string, Unidade>
      )[comercialNormal],
      conversaoPendente: false,
    };
  // Prefer weight/volume over counts such as 160 FATIAS or 192F.
  const multi = s.match(
    /(\d+)\s*(?:X|\/)\s*(\d+(?:[,.]\d+)?)\s*(KG|G|ML|L|UN)\b/,
  );
  const simples =
    s.match(/(\d+(?:[,.]\d+)?)\s*(KG|G|ML|L)\b/) || s.match(/(\d+)\s*(UN)\b/);
  const m = multi || simples;
  if (m) {
    const valor = multi
      ? Number(m[1]) * Number(m[2].replace(",", "."))
      : Number(m[1].replace(",", "."));
    const u = (multi ? m[3] : m[2]).toUpperCase();
    return {
      conteudo: valor / (u === "G" || u === "ML" ? 1000 : 1),
      unidade:
        u === "G" || u === "KG" ? "kg" : u === "L" || u === "ML" ? "L" : "un",
      conversaoPendente: false,
    };
  }
  const u = comercialNormal;
  if (["KG", "G", "L", "ML", "UN"].includes(u))
    return {
      conteudo: 1,
      unidade: (
        { KG: "kg", G: "g", L: "L", ML: "ml", UN: "un" } as Record<
          string,
          Unidade
        >
      )[u],
      conversaoPendente: false,
    };
  return { conteudo: 1, unidade: "un", conversaoPendente: true };
}
export function converterConteudo(
  conteudo: number,
  de: Unidade,
  para: Unidade,
): number {
  const base = {
    kg: ["massa", 1000],
    g: ["massa", 1],
    L: ["volume", 1000],
    ml: ["volume", 1],
    un: ["contagem", 1],
  } as const;
  if (base[de][0] !== base[para][0])
    throw new Error("Unidades incompatíveis; revise o conteúdo por embalagem");
  return (conteudo * base[de][1]) / base[para][1];
}
export function prepararLinha(
  db: Database,
  operacao: string,
  nota: Pick<Compra, "fornecedor" | "emitente">,
  linha: Compra["itens"][number],
) {
  const chave = chaveConversao(nota, linha);
  const chaveLegada = chaveConversao(nota, { ...linha, unidadeComercial: undefined });
  const ativos = db.insumos.filter((i) => i.restaurante_id === operacao && !insumoArquivado(i));
  const insumo = ativos.find((i) => i.conversoes?.some((c) => c.chave === chave)) ??
    ativos.find((i) => i.conversoes?.some((c) => c.chave === chaveLegada)) ??
    ativos.find((i) => i.conversoes?.some((c) => c.chave.startsWith(chaveLegada.slice(0, -1) + ",")));
  const exato = insumo?.conversoes?.find((c) => c.chave === chave);
  const legado = insumo?.conversoes?.find((c) => c.chave === chaveLegada);
  const anterior = legado && !exato && insumo ? [...(db.compras ?? [])].reverse().find((compra) =>
    compra.restaurante_id === operacao && compra.itens.some((item) =>
      item.insumo_id === insumo.id && !item.ignorar &&
      chaveConversao(compra, { ...item, unidadeComercial: undefined }) === chaveLegada)) : undefined;
  const mesmaUnidade = anterior?.itens.some((item) =>
    item.insumo_id === insumo?.id && !item.ignorar && chaveConversao(anterior, item) === chave);
  const salvo = exato ?? (mesmaUnidade ? legado : undefined);
  const embalagem = extrairEmbalagem(linha.nome, linha.unidadeComercial || linha.unidade);
  const declarado = extrairEmbalagem(linha.nome, "");
  const medidaComercial = ["KG", "G", "L", "ML"].includes(normalizar(linha.unidadeComercial ?? ""));
  const temConteudoDeclarado = medidaComercial || !declarado.conversaoPendente;
  if (salvo && insumo) {
    try {
      const conteudo = converterConteudo(salvo.conteudo, salvo.unidade, insumo.unidade);
      const atual = temConteudoDeclarado
        ? converterConteudo(embalagem.conteudo, embalagem.unidade, insumo.unidade)
        : conteudo;
      return {
        ...linha,
        conteudo: atual,
        unidade: insumo.unidade,
        insumo_id: insumo.id,
        conversaoPendente: !proximos(atual, conteudo),
      };
    } catch {
      return {
        ...linha,
        conteudo: embalagem.conteudo,
        unidade: insumo.unidade,
        insumo_id: insumo.id,
        conversaoPendente: true,
      };
    }
  }
  const id = insumo?.id ?? sugerirInsumo(db, operacao, linha.nome);
  const destino = insumo ?? db.insumos.find((i) => i.id === id);
  if (destino) {
    try {
      return {
        ...linha,
        ...embalagem,
        conteudo: converterConteudo(
          embalagem.conteudo,
          embalagem.unidade,
          destino.unidade,
        ),
        unidade: destino.unidade,
        insumo_id: id,
        conversaoPendente: embalagem.conversaoPendente || Boolean(legado && !mesmaUnidade && !temConteudoDeclarado),
      };
    } catch {
      return {
        ...linha,
        ...embalagem,
        unidade: destino.unidade,
        insumo_id: id,
        conversaoPendente: true,
      };
    }
  }
  return { ...linha, ...embalagem, insumo_id: id };
}
function proximos(a: number, b: number) {
  return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * Number.EPSILON * 8;
}

export function referenciaDaLinha(linha: Compra["itens"][number]) {
  return {
    quantidade: new Decimal(linha.quantidade).times(linha.conteudo ?? 1).toNumber(),
    preco: new Decimal(linha.valorUnitario).times(linha.quantidade).times(100).round().toNumber(),
  };
}

export function compraDeReferencia(db: Database, insumo: Insumo, mes: string) {
  if (insumo.precoPendente) return undefined;
  const competencia = Object.keys(insumo.historicoPrecos ?? {}).filter((m) => m <= mes).sort().at(-1);
  if (!competencia) return undefined;
  for (const compra of [...(db.compras ?? [])].reverse()) {
    if (compra.restaurante_id !== insumo.restaurante_id || !compra.data.startsWith(competencia + "-")) continue;
    const linha = compra.itens.findLast((l) => l.insumo_id === insumo.id && !l.ignorar);
    if (!linha || linha.unidade !== insumo.unidade) continue;
    const preco = new Decimal(linha.valorUnitario).times(linha.quantidade).times(100);
    const escala = new Decimal(10).pow(preco.decimalPlaces());
    const legado = { preco: preco.times(escala).toNumber(), quantidade: referenciaDaLinha(linha).quantidade * escala.toNumber() };
    const corresponde = (ref: { preco: number; quantidade: number }) =>
      ref.preco === insumo.preco && proximos(ref.quantidade, insumo.quantidade);
    if (corresponde(legado)) return { compra, linha };
    try {
      if (corresponde(snapshotCusto(linha))) return { compra, linha };
    } catch {
      // O histórico antigo pode conter representações que hoje exigem revisão.
    }
  }
  return undefined;
}

function unidadesDaEmbalagem(
  db: Database,
  mes: string,
  linha: Compra["itens"][number],
  anterior?: Insumo,
) {
  if (linha.unidade === "un") return undefined;
  const explicitas = linha.unidadesPorEmbalagem ??
    Number(linha.nome.match(/\b(\d+)\s*(?:FATIAS?|F|UN(?:IDADES?)?|PE[ÇC]AS?)\b/i)?.[1]);
  if (Number.isSafeInteger(explicitas) && explicitas > 0) return explicitas;
  if (!anterior?.unidadesNaCompra) return undefined;
  const ultima = compraDeReferencia(db, anterior, mes)?.linha;
  const pacoteAnterior = ultima ? ultima.conteudo ?? 1 : anterior.quantidade;
  const comercialAnterior = normalizar(ultima?.unidadeComercial ?? "");
  const comercialAtual = normalizar(linha.unidadeComercial ?? "");
  try {
    const conteudo = converterConteudo(linha.conteudo ?? 1, linha.unidade, anterior.unidade);
    const unidades = anterior.unidadesNaCompra * conteudo / anterior.quantidade;
    if ((!comercialAnterior || comercialAnterior === comercialAtual) &&
        proximos(conteudo, pacoteAnterior) && proximos(unidades, Math.round(unidades)))
      return Math.round(unidades);
  } catch {
    // A nova embalagem precisa ter sua contagem confirmada pelo operador.
  }
  throw new Error("Informe as unidades ou fatias por embalagem: " + linha.nome);
}

/** Keep cent values in the supported integer range without using the printed line total for cost. */
function snapshotCusto(linha: Compra["itens"][number]) {
  const limite = new Decimal(Number.MAX_SAFE_INTEGER);
  const pacotes = new Decimal(linha.quantidade);
  const conteudo = new Decimal(linha.conteudo ?? 1);
  const unitario = new Decimal(linha.valorUnitario).times(100);
  const normalizar = (preco: Decimal, numeroPacotes: Decimal) => {
    const quantidade = numeroPacotes.times(conteudo);
    const unidades = linha.unidadesPorEmbalagem === undefined || linha.unidade === "un"
      ? undefined : numeroPacotes.times(linha.unidadesPorEmbalagem);
    if (!preco.isInteger() || preco.gt(limite) || quantidade.gt(limite) || quantidade.toNumber() <= 0 ||
        (unidades !== undefined && (!unidades.isInteger() || unidades.gt(limite) || unidades.lte(0)))) return null;
    return { preco: preco.toNumber(), quantidade: quantidade.toNumber(), unidadesNaCompra: unidades?.toNumber() };
  };
  const escala = new Decimal(10).pow(unitario.decimalPlaces());
  const total = normalizar(unitario.times(pacotes), pacotes);
  const porEmbalagem = total ?? normalizar(unitario.times(escala), escala);
  if (porEmbalagem) return porEmbalagem;
  if (linha.unidadesPorEmbalagem === undefined && unitario.gt(0)) {
    const preco = Decimal.min(limite, limite.times(unitario).div(conteudo)).floor();
    const ajustado = normalizar(preco, preco.div(unitario));
    if (ajustado) return ajustado;
  }
  throw new Error("O preço ou a quantidade ultrapassa a precisão suportada: " + linha.nome);
}

/** Fiscal amounts are informational and never determine ingredient prices. */
export function resumoCompra(compra: Compra) {
  const soma = compra.itens.reduce((s, i) => s.plus(i.total), new Decimal(0));
  const desconto = compra.desconto ?? compra.itens.reduce((s, i) => s + (i.descontoItem ?? 0), 0);
  const calculado = soma.minus(desconto).plus(compra.frete ?? 0).plus(compra.outrasDespesas ?? 0);
  return { total: compra.totalNota ?? calculado.toNumber(), calculado: calculado.toNumber() };
}

export function custoUnitario(linha: Compra["itens"][number]) {
  return new Decimal(linha.valorUnitario).div(linha.conteudo ?? 1).toNumber();
}

/** Editing the unit cost changes only this row's commercial price and gross total. */
export function totalPorCusto(compra: Compra, index: number, custo: number) {
  if (!Number.isFinite(custo) || custo < 0) throw new Error("Custo inválido");
  const linha = compra.itens[index];
  return new Decimal(custo).times(linha.conteudo ?? 1).times(linha.quantidade).toDecimalPlaces(2).toNumber();
}
