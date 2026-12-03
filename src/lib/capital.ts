import { fixosOperacionaisVigentes } from "./fixos";
import { aluguelVigente, ratear } from "./rateio";
import type { Database } from "./types";

export interface Capital {
  restaurante_id: string;
  competencia: string;
  faturamento?: number;
  compras?: number;
  fornecedores?: number;
  estoqueReais?: number;
  estoqueDias?: number;
  estoqueEstimado?: boolean;
  fixos?: number;
  aluguel?: number;
  reserva?: number;
  pagamentos: { nome: string; percentual?: number; dias?: number }[];
}

export function despesasRecorrentesCapital(db: Database, id: string, mes: string) {
  const fixos = fixosOperacionaisVigentes(db, id, mes)?.fixos
    .reduce((total, item) => total + item.valor, 0);
  const aluguel = aluguelVigente(db, mes) ? ratear(db, mes)[id] : undefined;
  return { fixos, aluguel };
}

const valid = (v: number | undefined): v is number =>
  v !== undefined && Number.isFinite(v) && v >= 0;

export function custoDiarioCapital({ compras, fixos, aluguel }: Pick<Capital, "compras" | "fixos" | "aluguel">) {
  if (!valid(compras) || !valid(fixos) || !valid(aluguel)) return null;
  return (compras + fixos + aluguel) / 30;
}

// Valores monetários em centavos. Mês gerencial de 30 dias e reserva em centavos.
export function calcularCapital(c: Capital) {
  const pendentes: string[] = [];
  const { estoqueDias, estoqueReais } = c;
  const estoqueEmDias = valid(estoqueDias);
  const estoqueEmReais = valid(estoqueReais);
  for (const [key, label] of [
    ["compras", "Compras mensais"],
    ["fornecedores", "Prazo dos fornecedores"],
    ["fixos", "Despesas fixas"],
    ["aluguel", "Aluguel rateado"],
    ["reserva", "Reserva de segurança"],
  ] as const)
    if (!valid(c[key])) pendentes.push(label);
  if (c.compras === 0 && !estoqueEmDias && estoqueEmReais)
    pendentes.push("Compras mensais maiores que zero para calcular PME");
  if (!estoqueEmDias && !estoqueEmReais)
    pendentes.push("Estoque médio em reais ou dias");
  const mix = c.pagamentos.reduce((s, p) => s + (p.percentual ?? 0), 0);
  const mixCompleto = Math.abs(mix - 100) <= 0.001 && c.pagamentos.every(
    ({ percentual, dias }) => valid(percentual) && percentual <= 100 && (percentual === 0 || valid(dias)),
  );
  if (!mixCompleto) pendentes.push("Mix de pagamentos completo (100%) e prazos");

  const pmr = mixCompleto ? c.pagamentos.reduce(
    (total, { percentual, dias }) => percentual ? total + (percentual * (dias ?? 0)) / 100 : total,
    0,
  ) : null;
  let pme: number | null = null;
  if (estoqueEmDias) pme = estoqueDias;
  else if (estoqueEmReais && valid(c.compras) && c.compras > 0) pme = estoqueReais / (c.compras / 30);
  const pmp = valid(c.fornecedores) ? c.fornecedores : null;
  const ciclo = pmr !== null && pme !== null && pmp !== null ? pmr + pme - pmp : null;
  const diario = custoDiarioCapital(c);
  const necessarioSemReserva = ciclo !== null && diario !== null ? Math.max(0, ciclo * diario) : null;
  return {
    pendentes,
    pmr,
    pme,
    pmp,
    ciclo,
    diario,
    necessarioSemReserva,
    necessario: necessarioSemReserva !== null && valid(c.reserva) && !pendentes.length
      ? Math.round(necessarioSemReserva + c.reserva) : null,
  };
}
