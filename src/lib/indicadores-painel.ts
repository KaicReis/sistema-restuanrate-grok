import { dinheiro } from "./dna";
import { baseEquilibrio, calcularEquilibrio, demonstrativo } from "./financeiro";
import { dataAtualCaixa, resumirFluxoCaixa } from "./fluxo-caixa";
import { operacoes } from "./rateio";
import { resumoVendas, selecionarLinhasVendas } from "./resumo-vendas";
import type { Database } from "./types";
import { ticketMedioAnotai, totalizarVendasAnotai } from "./vendas-anotai";

export interface IndicadorPainel {
  id: string;
  rotulo: string;
  valor: number | null;
  formato: "moeda" | "percentual" | "inteiro";
  detalhe: string;
  aba: "relatorios" | "dre" | "equilibrio" | "fluxo-caixa";
}

const canaisAnotai = ["delivery", "retirada", "salao"] as const;

function ate(periodoAte?: string) {
  return periodoAte ? ` até ${periodoAte.split("-").reverse().slice(0, 2).join("/")}` : "";
}

function faturamentoPainel(
  db: Database, mes: string, setor: string,
  dre: ReturnType<typeof demonstrativo>, vendas: ReturnType<typeof resumoVendas>,
): Pick<IndicadorPainel, "valor" | "detalhe" | "aba"> {
  if (dre.fonteReceita === "dre") {
    return { valor: dre.receita, detalhe: "Receita após abatimentos · DRE do mês", aba: "dre" };
  }
  if (dre.receita !== null || vendas.total !== null) {
    const parcial = dre.receita !== null ? dre.receitaParcial : vendas.parcial;
    const periodoAte = dre.receitaAnotai?.periodoAte ?? vendas.periodoAte;
    return {
      valor: dre.receita ?? vendas.total,
      detalhe: `Anotaí${parcial ? " · cobertura parcial" : " · receita registrada"}${ate(periodoAte)}`,
      aba: "relatorios",
    };
  }
  if (dre.receitaBruta !== null) {
    return { valor: dre.receitaBruta, detalhe: "Vendas brutas no DRE · abatimentos pendentes", aba: "dre" };
  }
  const realizado = setor === "a-vila" ? undefined : db.dnas.find((d) =>
    d.restaurante_id === setor && d.competencia === mes && d.tipoFaturamento === "realizado" && !d.historico,
  );
  if (realizado) {
    return { valor: realizado.faturamento, detalhe: "Faturamento informado como realizado · DNA do mês", aba: "dre" };
  }
  if (dre.receitaEstimada) {
    const { valor, unidades, periodoAte, aposAbatimentos } = dre.receitaEstimada;
    const relatorio = db.vendasSetoresEstimadas?.find((v) => v.competencia === mes);
    const parcial = relatorio?.relatorioParcial || Boolean(relatorio?.itensPendentes?.length) || vendas.parcial;
    return {
      valor: aposAbatimentos ?? valor,
      detalhe: `Estimativa${parcial ? " parcial" : ""} por item vendido · ${unidades} unidades${ate(periodoAte)}`,
      aba: "relatorios",
    };
  }
  return { valor: null, detalhe: "Receita do mês pendente", aba: "relatorios" };
}

function pedidosPainel(setor: string, vendas: ReturnType<typeof resumoVendas>) {
  const { venda, registro, coberturaSalao, periodoAte, parcial } = vendas;
  const periodo = parcial ? ` · cobertura parcial${ate(periodoAte)}` : "";
  if (venda && setor === "a-vila") {
    const totais = totalizarVendasAnotai(venda);
    const expirados = Object.values(venda.expiradosPorCanal ?? {}).reduce((soma, canal) => soma + canal.pedidos, 0);
    return { ...totais, detalhe: `Anotaí${expirados ? ` · inclui ${expirados} expirados contabilizados` : ""}${periodo}` };
  }
  if (venda && registro) {
    // Um pedido pode pertencer a vários setores, mas tem só um canal.
    const linhas = selecionarLinhasVendas(registro, setor, canaisAnotai, coberturaSalao);
    if (linhas.length && linhas.every((l) => l.pedidos !== undefined)) {
      return {
        pedidos: linhas.reduce((soma, l) => soma + (l.pedidos ?? 0), 0),
        subtotal: linhas.reduce((soma, l) => soma + l.subtotal, 0),
        detalhe: `Anotaí · pedidos com itens do setor${periodo}`,
      };
    }
  }
  return {
    pedidos: null, subtotal: null,
    detalhe: setor === "a-vila" ? "Contagem de pedidos do Anotaí pendente" : "Contagem por pedido do setor pendente no Anotaí",
  };
}

export function indicadoresPainel(db: Database, mes: string, setor: string): IndicadorPainel[] {
  const dre = demonstrativo(db, mes, setor);
  const vendas = resumoVendas(db, mes, setor);
  const pedidos = pedidosPainel(setor, vendas);
  const ticket = pedidos.subtotal !== null && pedidos.pedidos !== null
    ? ticketMedioAnotai(pedidos.subtotal, pedidos.pedidos) : null;
  const receita = dre.receita !== null && dre.receita > 0 && !dre.receitaParcial ? dre.receita : null;
  const cmv = receita !== null && dre.cmv !== null ? dre.cmv / receita : null;
  const contribuicao = receita !== null && dre.contribuicao !== null ? dre.contribuicao / receita : null;
  const resultadoDeReferencia = dre.fonteFixos === "dna" || dre.aluguelProvisorio;
  const base = baseEquilibrio(db, mes, setor);
  const ponto = calcularEquilibrio(base.fixos, contribuicao, base.receitaReal, null).ponto;
  const idsCaixa = setor === "a-vila" ? operacoes(db).map((r) => r.id) : [setor];
  const caixa = resumirFluxoCaixa(db.saldosCaixa ?? [], db.movimentosCaixa ?? [], idsCaixa, mes, dataAtualCaixa());

  return [
    { id: "faturamento", rotulo: "Faturamento", formato: "moeda", ...faturamentoPainel(db, mes, setor, dre, vendas) },
    { id: "pedidos", rotulo: "Pedidos", valor: pedidos.pedidos, formato: "inteiro", detalhe: pedidos.detalhe, aba: "relatorios" },
    { id: "ticket", rotulo: "Ticket médio", valor: ticket, formato: "moeda", aba: "relatorios",
      detalhe: ticket === null ? pedidos.detalhe : `Anotaí · ${setor === "a-vila" ? "vendas sem frete" : "valor do setor"} por pedido${vendas.parcial ? ` · parcial${ate(vendas.periodoAte)}` : ""}` },
    { id: "cmv", rotulo: "CMV", valor: cmv, formato: "percentual", aba: "dre",
      detalhe: cmv !== null ? `${dinheiro(dre.cmv!)} de CMV realizado no DNA` : "Requer CMV realizado e receita comparável" },
    { id: "contribuicao", rotulo: "Margem de contribuição", valor: contribuicao, formato: "percentual", aba: "dre",
      detalhe: contribuicao !== null ? `${dinheiro(dre.contribuicao!)} após CMV, variáveis e impostos` : "Requer receita, CMV, variáveis e impostos apurados" },
    { id: "margem", rotulo: "Margem operacional", valor: dre.margem, formato: "percentual", aba: "dre",
      detalhe: dre.margem === null || dre.resultado === null ? "Resultado do DRE pendente"
        : `Resultado ${resultadoDeReferencia ? "de referência " : ""}de ${dinheiro(dre.resultado)}${resultadoDeReferencia ? " · fixos ou aluguel de referência" : " · DRE do mês"}` },
    { id: "equilibrio", rotulo: "Ponto de equilíbrio", valor: ponto, formato: "moeda", aba: "equilibrio",
      detalhe: ponto !== null ? (resultadoDeReferencia ? "Com fixos ou aluguel de referência" : "Com custos apurados no DRE")
        : base.fixos === null ? "Fixos com aluguel e margem de contribuição necessários"
          : `${dinheiro(base.fixos)} de fixos com aluguel · ${contribuicao === null ? "margem pendente" : "requer margem positiva"}` },
    { id: "caixa", rotulo: "Saldo de caixa", valor: caixa.saldoRealizado, formato: "moeda", aba: "fluxo-caixa",
      detalhe: caixa.saldoInicial === null ? "Saldo de abertura pendente" : "Abertura e movimentações realizadas registradas" },
  ];
}
