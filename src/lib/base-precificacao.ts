import Decimal from "decimal.js";
import { z } from "zod";
import { receitaAposAbatimentos } from "./rateio";
import { resumoVendas } from "./resumo-vendas";
import type { Database, DNA } from "./types";

const centavos = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const anoBase = z.number().int().min(2000).max(2100);
const competencia = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const realizadoOuEstimado = z.enum(["anotai", "dre", "dna", "estimativa", "estimativa_cobertura"]);
const mesBase = z.strictObject({
  competencia,
  valor: centavos,
  fonte: z.enum([...realizadoOuEstimado.options, "substituido"]),
});

// Mantém a leitura dos backups gravados antes da média anual automática.
export const basePrecificacaoSchema = z.discriminatedUnion("modo", [
  z.strictObject({ modo: z.literal("mensal"), restaurante_id: z.string().min(1).max(500) }),
  z.strictObject({ modo: z.literal("manual"), restaurante_id: z.string().min(1).max(500), valor: centavos.min(1) }),
  z.strictObject({
    modo: z.literal("media"),
    restaurante_id: z.string().min(1).max(500),
    valor: centavos.min(1),
    ano: anoBase,
    meses: z.array(mesBase).min(1).max(12),
    menorMes: competencia,
  }),
]).superRefine((base, ctx) => {
  if (base.modo !== "media") return;
  const pior = base.meses.find((mes) => mes.competencia === base.menorMes && mes.fonte !== "substituido");
  const consistente = pior && base.meses.every((mes, i) =>
    mes.competencia === `${base.ano}-${String(i + 1).padStart(2, "0")}` &&
    (mes.fonte === "substituido" ? mes.valor === pior.valor : mes.valor >= pior.valor));
  if (!consistente || mediaCentavos(base.meses) !== base.valor) {
    ctx.addIssue({ code: "custom", message: "A memória de cálculo da base de precificação não confere." });
  }
});

export type BasePrecificacao = z.infer<typeof basePrecificacaoSchema>;
type FonteMensal = Pick<Database, "restaurantes" | "dnas" | "fechamentosFinanceiros" | "vendasAnotai" | "vendasSetorCanal">;
export type MesRealizado = { competencia: string; valor: number; fonte: "anotai" | "dre" | "dna" };
export type BaseAnualRealizada = { inicio: string; fim: string; meses: MesRealizado[]; valor: number };

function mediaCentavos(meses: readonly { valor: number }[]) {
  return meses.reduce((total, mes) => total.plus(mes.valor), new Decimal(0)).div(meses.length).round().toNumber();
}

function receitaValida(valor: number | null | undefined): valor is number {
  return typeof valor === "number" && Number.isSafeInteger(valor) && valor >= 0;
}

function valorDoMes(db: FonteMensal, setor: string, mes: string): MesRealizado | null {
  const vendas = resumoVendas(db, mes, setor);
  if (!vendas.parcial && receitaValida(vendas.totalDetalhado)) {
    return { competencia: mes, valor: vendas.totalDetalhado, fonte: "anotai" };
  }

  const dre = receitaAposAbatimentos(db.fechamentosFinanceiros?.find(
    (item) => item.restaurante_id === setor && item.competencia === mes,
  ));
  if (receitaValida(dre)) return { competencia: mes, valor: dre, fonte: "dre" };

  const dna = db.dnas.find((item) =>
    item.restaurante_id === setor && item.competencia === mes &&
    item.tipoFaturamento === "realizado" && !item.historico,
  );
  return receitaValida(dna?.faturamento) ? { competencia: mes, valor: dna.faturamento, fonte: "dna" } : null;
}

export function competenciasEncerradasBaseAnual(mesSelecionado: string, mesAtual: string): string[] {
  if (!competencia.safeParse(mesSelecionado).success || !competencia.safeParse(mesAtual).success) return [];
  const corte = mesSelecionado < mesAtual ? mesSelecionado : mesAtual;
  const [ano, mes] = corte.split("-").map(Number);
  if (!anoBase.safeParse(ano).success) return [];
  const primeiroMes = mes - 1 - 12;
  return Array.from({ length: 12 }, (_, indice) =>
    new Date(Date.UTC(ano, primeiroMes + indice, 1)).toISOString().slice(0, 7),
  );
}

export function baseAnualRealizada(
  db: FonteMensal, setor: string, mesSelecionado: string, mesAtual: string,
): BaseAnualRealizada | null {
  if (setor === "a-vila" || !db.restaurantes.some((r) => r.id === setor && !r.grupo)) return null;
  const encerradas = competenciasEncerradasBaseAnual(mesSelecionado, mesAtual);
  const meses = encerradas
    .map((mes) => valorDoMes(db, setor, mes))
    .filter((mes) => mes !== null);
  return meses.length
    ? { inicio: encerradas[0], fim: encerradas[encerradas.length - 1], meses, valor: mediaCentavos(meses) }
    : null;
}

export function dnaParaPrecificacao(db: FonteMensal, dna: DNA, mesAtual: string): DNA {
  const base = baseAnualRealizada(db, dna.restaurante_id, dna.competencia, mesAtual);
  return { ...dna, faturamento: base?.valor ?? 0 };
}
