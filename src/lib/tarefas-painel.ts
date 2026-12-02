import { alertasDeInsumos } from "./alertas-insumos";
import { calcularContribuicao, dinheiro, dnaDaCompetencia, entradaPreco } from "./dna";
import { demonstrativo } from "./financeiro";
import { dataAtualCaixa } from "./fluxo-caixa";
import { insumoArquivado } from "./insumos";
import { operacoes } from "./rateio";
import { resumoVendas } from "./resumo-vendas";
import type { Database, Restaurante } from "./types";
import { faturamentoConsolidadoNoMes, totalizarVendasAnotai } from "./vendas-anotai";
import { insumosMes } from "./v2";
import { preparoPendente } from "../components/readiness";

export type TarefaPainel = {
  id: string;
  titulo: string;
  detalhe: string;
  acao: string;
  prioridade: "urgente" | "revisar";
  aba: "relatorios" | "dre" | "insumos" | "fichas" | "receitas" | "precos" | "fluxo-caixa";
  filtro?: string;
  operacaoId?: string;
};

function quantidade(total: number, singular: string, plural: string) {
  return `${total} ${total === 1 ? singular : plural}`;
}

function exemplos(nomes: string[]) {
  return nomes.length > 2 ? `${nomes.slice(0, 2).join(", ")} e mais ${nomes.length - 2}` : nomes.join(" e ");
}

function dataBR(data: string) {
  return data.split("-").reverse().join("/");
}

function tarefaVendas(db: Database, mes: string, setores: Restaurante[], mesAtual: string): TarefaPainel | null {
  const { venda, registro, matrizDesatualizada, periodoAte, coberturaSalao } = resumoVendas(db, mes, "a-vila");
  const consolidado = faturamentoConsolidadoNoMes(db, mes);
  const estimativa = db.vendasSetoresEstimadas?.find((v) => v.competencia === mes);
  const setoresEstimados = setores.filter(({ id }) =>
    estimativa?.setores.some((s) => s.restaurante_id === id && s.unidades > 0),
  );
  const temEstimativa = setoresEstimados.length > 0 || (setores.length > 1 && !!estimativa?.itensPendentes?.length);
  const temHistorico = db.vendasAnotai?.some((v) => v.competencia < mes) ||
    db.faturamentosConsolidados?.some((v) => v.competencia < mes);
  if (!venda && !registro && !matrizDesatualizada && !consolidado && !temEstimativa && !temHistorico) return null;

  const tarefa: TarefaPainel = {
    id: `${mes}:vendas`,
    titulo: "Conciliar vendas por operação e canal",
    detalhe: "",
    acao: "Abrir vendas do Anotaí",
    prioridade: "revisar",
    aba: "relatorios",
    operacaoId: "a-vila",
  };
  const ate = periodoAte ?? consolidado?.periodoAte;
  const salao = venda ? coberturaSalao : consolidado?.coberturaSalao;
  const pedidos = venda ? totalizarVendasAnotai(venda).pedidos : null;
  const cobertura = [
    ate ? `Pedidos com cobertura até ${dataBR(ate)}.` : "",
    (pedidos === null || pedidos > 0 || ate) && salao === "ausente" ? "Sem cobertura do salão." : "",
    salao === "parcial" ? "Cobertura parcial do salão." : "",
  ].filter(Boolean).join(" ");
  const notaEstimativa = temEstimativa ? "Há uma estimativa a preços de referência." : "";

  if (matrizDesatualizada) {
    tarefa.titulo = "Atualizar a conciliação das vendas";
    tarefa.detalhe = "Os totais dos pedidos mudaram. Reimporte os CSVs de pedidos e itens do mesmo período.";
    tarefa.prioridade = mes < mesAtual ? "urgente" : "revisar";
  } else if (!venda) {
    tarefa.titulo = "Importar pedidos do Anotaí";
    tarefa.detalhe = consolidado ? "Existe um total da Vila. Importe os pedidos e itens para conferir os valores por operação e canal."
      : "Importe os pedidos da competência para apurar as vendas. Use o CSV de itens para conferir os valores por operação e canal.";
  } else if ((!registro || !registro.linhas.length) && pedidos) {
    tarefa.detalhe = "Os totais dos pedidos estão registrados. Importe os CSVs de pedidos e itens do mesmo período para separar as vendas.";
  } else if (cobertura) {
    tarefa.titulo = "Completar a cobertura das vendas";
    tarefa.detalhe = "Confira se há pedidos do período ou vendas do salão a acrescentar ao relatório.";
  } else {
    const semLinhas = setoresEstimados.filter(({ id }) => resumoVendas(db, mes, id).totalDetalhado === undefined);
    if (pedidos === 0 || !semLinhas.length) return null;
    tarefa.detalhe = `${exemplos(semLinhas.map(({ nome }) => nome))} sem linhas conciliadas. Confira a classificação dos itens dos pedidos.`;
  }

  tarefa.detalhe = [tarefa.detalhe, cobertura, notaEstimativa].filter(Boolean).join(" ");
  return tarefa;
}

function camposPendentesDre(db: Database, mes: string, setor: string) {
  const dre = demonstrativo(db, mes, setor);
  if (dre.resultado !== null) return null;
  const temMovimento = dre.receita !== null || dre.receitaBruta !== null || dre.receitaEstimada !== null ||
    dre.descontos !== null || dre.estornos !== null || dre.impostos !== null || dre.cmv !== null || dre.variaveis !== null ||
    db.fechamentosFinanceiros?.some((f) => f.restaurante_id === setor && f.competencia === mes) ||
    db.compras?.some((compra) => compra.restaurante_id === setor && compra.data.startsWith(`${mes}-`)) ||
    db.movimentosCaixa?.some((m) => m.restaurante_id === setor && m.data.startsWith(`${mes}-`));
  if (!temMovimento) return null;

  const campos = [
    ...(dre.receita === null ? [
      ...(dre.receitaBruta === null ? ["vendas brutas"] : []),
      ...(dre.descontos === null ? ["descontos"] : []),
      ...(dre.estornos === null ? ["estornos e devoluções"] : []),
    ] : dre.receitaParcial ? ["receita com cobertura completa"] : []),
    ...(dre.impostos === null ? ["impostos realizados"] : []),
    ...(dre.cmv === null ? ["CMV real no DNA"] : []),
    ...(dre.variaveis === null ? ["despesas variáveis reais no DNA"] : []),
    ...(dre.fixos === null ? ["despesas fixas"] : []),
  ];
  return campos.length ? { campos, estimativa: dre.receitaEstimada?.valor } : null;
}

function precosComContribuicaoNegativa(db: Database, mes: string, setor: string) {
  const dna = dnaDaCompetencia(db.dnas, setor, mes);
  if (!dna) return [];
  const canais = new Map(db.canais.filter((c) => c.restaurante_id === setor && c.competencia === mes).map((c) => [c.id, c]));
  const produtos = new Map(db.produtos.filter((p) => p.restaurante_id === setor && !p.pendente).map((p) => [p.id, p]));
  return db.precos.flatMap((preco) => {
    if (preco.restaurante_id !== setor || preco.valor <= 0) return [];
    const canal = canais.get(preco.canal_id);
    const produto = produtos.get(preco.produto_id);
    if (!canal || !produto) return [];
    try {
      const entrada = entradaPreco(dna, canal, produto, db.insumos, db.receitas);
      // O prejuízo já é verificável nos custos diretos e taxas do canal, sem alíquota de referência.
      const contribuicao = calcularContribuicao({ ...entrada, impostos: 0 }, preco.valor);
      return contribuicao?.isNegative() && !contribuicao.isZero()
        ? [{ nome: `${produto.nome} (${canal.nome})`, valor: contribuicao.toNumber() }] : [];
    } catch {
      return []; // Fichas com custos pendentes têm sua própria tarefa.
    }
  }).sort((a, b) => a.valor - b.valor);
}

function tarefasOperacao(db: Database, mes: string, { id }: Restaurante, hoje: string) {
  const tarefas: TarefaPainel[] = [];
  function adicionar(tipo: string, tarefa: Omit<TarefaPainel, "id" | "operacaoId" | "prioridade">, prioridade: TarefaPainel["prioridade"] = "revisar") {
    tarefas.push({ ...tarefa, id: `${mes}:${id}:${tipo}`, operacaoId: id, prioridade });
  }

  const vencidas = (db.movimentosCaixa ?? []).filter((m) =>
    m.restaurante_id === id && m.tipo === "saida" && m.situacao === "previsto" && m.data < hoje &&
    (m.data.startsWith(`${mes}-`) || (mes === hoje.slice(0, 7) && m.data < `${mes}-01`)),
  );
  if (vencidas.length) adicionar("caixa-vencidas", {
    titulo: quantidade(vencidas.length, "conta vencida", "contas vencidas"),
    detalhe: `${dinheiro(vencidas.reduce((total, m) => total + m.valorCentavos, 0))} em aberto. Registre o pagamento ou atualize o vencimento.`,
    acao: "Ver contas vencidas", aba: "fluxo-caixa", filtro: "vencidas",
  }, "urgente");

  const precosNegativos = precosComContribuicaoNegativa(db, mes, id);
  if (precosNegativos.length) adicionar("precos-negativos", {
    titulo: quantidade(precosNegativos.length, "preço com contribuição negativa", "preços com contribuição negativa"),
    detalhe: `${exemplos(precosNegativos.map(({ nome }) => nome))}. Os custos diretos e taxas do canal já superam o preço antes de impostos e do rateio.`,
    acao: "Revisar precificação", aba: "precos",
  }, "urgente");

  const dre = camposPendentesDre(db, mes, id);
  if (dre) adicionar("dre", {
    titulo: "Completar o DRE",
    detalhe: `${dre.estimativa !== undefined ? `As vendas brutas estimadas somam ${dinheiro(dre.estimativa)}. ` : ""}Preencha ${new Intl.ListFormat("pt-BR").format(dre.campos)} para apurar o resultado do mês.`,
    acao: "Abrir DRE", aba: "dre",
  });

  const pendentes = db.insumos.filter((i) => i.restaurante_id === id && !insumoArquivado(i) && i.precoPendente);
  if (pendentes.length) adicionar("insumos-pendentes", {
    titulo: quantidade(pendentes.length, "insumo com preço pendente", "insumos com preço pendente"),
    detalhe: `${exemplos(pendentes.map(({ nome }) => nome))}. Confira os valores de compra da competência.`,
    acao: "Ver insumos pendentes", aba: "insumos", filtro: "pendentes",
  });

  const fichas = db.produtos.filter((p) => p.restaurante_id === id && preparoPendente(db, mes, p));
  if (fichas.length) adicionar("fichas-pendentes", {
    titulo: quantidade(fichas.length, "ficha técnica pendente", "fichas técnicas pendentes"),
    detalhe: `${exemplos(fichas.map(({ nome }) => nome))}. Consulte o que impede o cálculo do custo de cada ficha.`,
    acao: "Ver fichas pendentes", aba: "fichas", filtro: "pendentes",
  });

  const receitas = (db.receitas ?? []).filter((r) => r.restaurante_id === id && preparoPendente(db, mes, r, true));
  if (receitas.length) adicionar("receitas-pendentes", {
    titulo: quantidade(receitas.length, "receita da casa pendente", "receitas da casa pendentes"),
    detalhe: `${exemplos(receitas.map(({ nome }) => nome))}. Revise os custos e a composição.`,
    acao: "Ver receitas pendentes", aba: "receitas", filtro: "pendentes",
  });

  const altas = alertasDeInsumos(db, id, mes).filter((alta) => alta.pratos.length > 0);
  const pratos = new Set(altas.flatMap(({ pratos }) => pratos.map(({ produto }) => produto.id)));
  if (altas.length) adicionar("insumos-altas", {
    titulo: "Revisar altas de preço nos insumos",
    detalhe: `${exemplos(altas.map(({ nome }) => nome))}. A alta afeta ${quantidade(pratos.size, "ficha técnica", "fichas técnicas")}.`,
    acao: "Ver altas e pratos afetados", aba: "insumos",
  });
  return tarefas;
}

export function tarefasPainel(db: Database, mes: string, setor: string, hoje = dataAtualCaixa()): TarefaPainel[] {
  const mesAtual = hoje.slice(0, 7);
  if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(mes) || mes > mesAtual) return [];
  const grupo = setor === "a-vila" || db.restaurantes.some((r) => r.id === setor && r.grupo);
  const setores = operacoes(db).filter((r) => grupo || r.id === setor);
  if (!setores.length) return [];

  const dbMes = { ...db, insumos: insumosMes(db, mes) };
  const tarefas = setores.flatMap((operacao) => tarefasOperacao(dbMes, mes, operacao, hoje));
  const vendas = tarefaVendas(db, mes, setores, mesAtual);
  if (vendas?.prioridade === "urgente") tarefas.push(vendas);
  else if (vendas) tarefas.unshift(vendas);
  return tarefas.sort((a, b) => Number(b.prioridade === "urgente") - Number(a.prioridade === "urgente"));
}
