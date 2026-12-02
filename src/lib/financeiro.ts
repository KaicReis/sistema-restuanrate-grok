import Decimal from "decimal.js";
import { fixosOperacionaisVigentes } from "./fixos";
import type { Database } from "./types";
import { aluguelVigente, operacoes, rateioAluguel, receitaAposAbatimentos } from "./rateio";
import { resumoVendas } from "./resumo-vendas";
import { faturamentoConsolidadoNoMes, type FaturamentoConsolidado } from "./vendas-anotai";

export interface FechamentoFinanceiro {
  restaurante_id: string;
  competencia: string;
  receitaBruta?: number;
  descontos?: number;
  estornos?: number;
  impostos?: number;
  fixos?: number;
}

function somarCompleto(valores: (number | null | undefined)[]): number | null {
  if (!valores.length || valores.some((v) => v == null)) return null;
  return valores.reduce<number>((total, valor) => total + (valor ?? 0), 0);
}

function faturamentoAnotaiDoSetor(db: Database, mes: string, id: string): FaturamentoConsolidado | null {
  const { venda, coberturaSalao, periodoAte, totalDetalhado } = resumoVendas(db, mes, id);
  if (!venda || totalDetalhado === undefined) return null;
  return {
    competencia: mes, valor: totalDetalhado, fonte: "anotai", coberturaSalao,
    ...(periodoAte && { periodoAte }),
  };
}

function baseMensal(db: Database, mes: string, id: string) {
  const grupo = id === "a-vila";
  const operacoesSelecionadas = operacoes(db).filter(
    (operacao) => grupo || operacao.id === id,
  );
  const { valores: rateios, criterio } = rateioAluguel(db, mes);
  const totalAluguel = aluguelVigente(db, mes)?.valor ?? 0;
  return {
    aluguel: grupo ? totalAluguel : (rateios[id] ?? 0),
    aluguelProvisorio: !grupo && rateios[id] > 0 && (criterio === "fixo-provisorio" || criterio === "igual-provisorio"),
    faturamentoAnotai: grupo ? faturamentoConsolidadoNoMes(db, mes) : faturamentoAnotaiDoSetor(db, mes, id),
    linhas: operacoesSelecionadas.map((operacao) => ({
      dna: db.dnas.find(
        (d) => d.restaurante_id === operacao.id && d.competencia === mes,
      ),
      fechamento: db.fechamentosFinanceiros?.find(
        (f) => f.restaurante_id === operacao.id && f.competencia === mes,
      ),
      fixosRecorrentes: fixosOperacionaisVigentes(db, operacao.id, mes)?.fixos
        .reduce((total, fixo) => total + fixo.valor, 0),
    })),
  };
}

function apurar({ linhas, aluguel, aluguelProvisorio, faturamentoAnotai }: ReturnType<typeof baseMensal>) {
  const receitaBruta = somarCompleto(linhas.map(({ fechamento }) => fechamento?.receitaBruta));
  const descontos = somarCompleto(linhas.map(({ fechamento }) => fechamento?.descontos));
  const estornos = somarCompleto(linhas.map(({ fechamento }) => fechamento?.estornos));
  const impostos = somarCompleto(linhas.map(({ fechamento }) => fechamento?.impostos));
  const fixosRealizados = somarCompleto(linhas.map(({ fechamento }) => fechamento?.fixos));
  const fixos = fixosRealizados ?? somarCompleto(
    linhas.map(({ fechamento, fixosRecorrentes }) => fechamento?.fixos ?? fixosRecorrentes),
  );
  const fonteFixos = fixosRealizados !== null ? "realizado" as const : fixos !== null ? "dna" as const : null;
  const cmv = somarCompleto(linhas.map(({ dna }) => dna?.cmvReal));
  const variaveis = somarCompleto(linhas.map(({ dna }) => dna?.variaveisReais));
  const receitaFechada = somarCompleto(linhas.map(({ fechamento }) => receitaAposAbatimentos(fechamento)));
  const receitaAnotai = receitaFechada === null ? faturamentoAnotai ?? null : null;
  const receita = receitaFechada ?? receitaAnotai?.valor ?? null;
  const fonteReceita = receitaFechada !== null ? "dre" as const : receitaAnotai ? "anotai" as const : null;
  const receitaParcial = Boolean(receitaAnotai &&
    (receitaAnotai.periodoAte || receitaAnotai.coberturaSalao !== "integral"));
  const contribuicao = receitaParcial || receita === null || impostos === null || cmv === null || variaveis === null
    ? null
    : receita - impostos - cmv - variaveis;
  const resultado = contribuicao === null || fixos === null || aluguel === null
    ? null
    : contribuicao - fixos - aluguel;
  return {
    receitaBruta, descontos, estornos, receita, fonteReceita, receitaAnotai, receitaParcial, impostos, cmv, variaveis,
    contribuicao, fixos, fonteFixos, aluguel, aluguelProvisorio, resultado,
    margem: receita !== null && receita > 0 && resultado !== null ? resultado / receita : null,
  };
}

export function demonstrativo(db: Database, mes: string, id: string) {
  const base = baseMensal(db, mes, id);
  const dre = apurar(base);
  const relatorio = dre.receita === null && dre.receitaBruta === null && id !== "a-vila"
    ? db.vendasSetoresEstimadas?.find(({ competencia }) => competencia === mes)
    : undefined;
  const setor = relatorio?.setores.find(({ restaurante_id, unidades }) => restaurante_id === id && unidades > 0);
  const abatimentos = somarCompleto([dre.descontos, dre.estornos]);
  const receitaEstimada = setor && relatorio
    ? {
        valor: setor.valor, unidades: setor.unidades, periodoAte: relatorio.periodoAte,
        aposAbatimentos: abatimentos !== null && abatimentos <= setor.valor ? setor.valor - abatimentos : null,
      }
    : null;
  const dna = id === "a-vila" ? undefined : base.linhas[0]?.dna;
  const aliquotaReferencia = dna && !dna.historico && dna.imposto > 0 ? dna.imposto : null;
  const baseTributavel = dre.receita ?? receitaEstimada?.aposAbatimentos ?? null;
  const impostosEstimados = dre.impostos === null && baseTributavel !== null && baseTributavel >= 0 && aliquotaReferencia !== null
    ? new Decimal(baseTributavel).times(aliquotaReferencia).div(100).round().toNumber()
    : null;
  return { ...dre, receitaEstimada, aliquotaReferencia, impostosEstimados };
}

export function ultimaReceitaDisponivelDre(db: Database, mes: string, id: string) {
  const competencias = new Set([
    ...(db.vendasSetoresEstimadas ?? []).filter((v) => v.setores.some((s) => s.restaurante_id === id)).map((v) => v.competencia),
    ...(db.vendasSetorCanal ?? []).filter((v) => !v.desatualizada && v.linhas.some((l) => l.restaurante_id === id)).map((v) => v.competencia),
    ...(db.fechamentosFinanceiros ?? []).filter((f) => f.restaurante_id === id && f.receitaBruta !== undefined).map((f) => f.competencia),
  ]);
  for (const competencia of [...competencias].filter((c) => c < mes).sort().reverse()) {
    const dre = demonstrativo(db, competencia, id);
    if (dre.receita !== null) return { competencia, valor: dre.receita, fonte: dre.receitaParcial ? "parcial" : "registrada" };
    if (dre.receitaEstimada) return { competencia, valor: dre.receitaEstimada.valor, fonte: "estimada" };
    if (dre.receitaBruta !== null) return { competencia, valor: dre.receitaBruta, fonte: "bruta" };
  }
  return null;
}

export function baseEquilibrio(db: Database, mes: string, id: string) {
  const base = baseMensal(db, mes, id);
  const dre = apurar(base);
  const receitaReal = dre.receitaParcial ? null : dre.receita;
  const receitaPositiva = receitaReal !== null && receitaReal > 0 ? receitaReal : null;
  const taxaReal = (valor: number | null) =>
    receitaPositiva !== null && valor !== null ? valor / receitaPositiva : null;
  const impostosRealizados = taxaReal(dre.impostos);
  const faturamentoReferencia = somarCompleto(
    base.linhas.map(({ dna }) => dna?.faturamento),
  );
  const impostosReferencia = somarCompleto(
    base.linhas.map(({ dna }) =>
      dna ? (dna.imposto / 100) * dna.faturamento : null,
    ),
  );
  const impostoDna = base.linhas.length === 1 && base.linhas[0].dna
    ? base.linhas[0].dna.imposto / 100
    : faturamentoReferencia !== null && faturamentoReferencia > 0 && impostosReferencia !== null
      ? impostosReferencia / faturamentoReferencia
      : null;
  return {
    receitaReal,
    fixos: somarCompleto([dre.fixos, dre.aluguel]),
    fonteFixos: dre.fonteFixos,
    aliquotas: {
      cmv: taxaReal(dre.cmv),
      variaveis: taxaReal(dre.variaveis),
      impostos: impostosRealizados ?? impostoDna,
    },
    fonteAliquotas: receitaPositiva !== null && dre.cmv !== null && dre.variaveis !== null && impostosRealizados !== null
      ? "realizado" as const
      : impostoDna !== null && impostosRealizados === null ? "dna" as const : null,
  };
}

export function calcularEquilibrio(
  fixos: number | null,
  margemContribuicao: number | null,
  receitaReal: number | null,
  diasRestantes: number | null,
) {
  const margem = margemContribuicao === null
    ? 0
    : Number.isFinite(margemContribuicao) ? Number(margemContribuicao.toFixed(12)) : 0;
  const meta = fixos !== null && fixos >= 0 && Number.isSafeInteger(fixos) && margem > 0
    ? new Decimal(fixos).div(margem).ceil().toNumber()
    : null;
  const ponto = meta !== null && Number.isSafeInteger(meta) ? meta : null;
  const falta = ponto !== null && receitaReal !== null
    ? Math.max(0, ponto - receitaReal)
    : null;
  const porDia = falta !== null && diasRestantes !== null && diasRestantes > 0
    ? Math.ceil(falta / diasRestantes)
    : null;
  return { ponto, falta, porDia };
}
