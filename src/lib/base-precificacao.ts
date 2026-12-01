import Decimal from "decimal.js";
import { z } from "zod";
import { receitaAposAbatimentos } from "./rateio";
import { resumoVendas } from "./resumo-vendas";
import { competenciaAtual } from "./storage/seed";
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

// Preserva a leitura das bases manuais e das médias fixadas em backups antigos.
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
type FonteMensal = Pick<Database, "restaurantes" | "dnas" | "fechamentosFinanceiros" | "vendasAnotai" | "vendasSetorCanal" | "vendasSetoresEstimadas">;
type DadosBasePrecificacao = FonteMensal & Pick<Database, "basesPrecificacao">;
export type MesPrecificacao = {
  competencia: string;
  valor: number;
  fonte: "anotai" | "dre" | "dna" | "estimativa" | "estimativa_parcial";
};
export type BaseAnualPrecificacao = { inicio: string; fim: string; meses: MesPrecificacao[]; valor: number };
export type BaseEfetivaPrecificacao = (BaseAnualPrecificacao & { modo: "automatica" }) |
  Exclude<BasePrecificacao, { modo: "mensal" }>;

function mediaCentavos(meses: readonly { valor: number }[]) {
  return meses.reduce((total, mes) => total.plus(mes.valor), new Decimal(0)).div(meses.length).round().toNumber();
}

function receitaValida(valor: number | null | undefined): valor is number {
  return typeof valor === "number" && Number.isSafeInteger(valor) && valor >= 0;
}

function ultimoDiaDoMes(competencia: string) {
  const [ano, mes] = competencia.split("-").map(Number);
  return `${competencia}-${new Date(Date.UTC(ano, mes, 0)).getUTCDate()}`;
}

function valorDoMes(db: FonteMensal, setor: string, mes: string): MesPrecificacao | null {
  const vendas = resumoVendas(db, mes, setor);
  const temLinhaDoSetor = vendas.registro?.linhas.some((linha) => linha.restaurante_id === setor);
  if (!vendas.parcial && temLinhaDoSetor && receitaValida(vendas.totalDetalhado)) {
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
  if (receitaValida(dna?.faturamento)) return { competencia: mes, valor: dna.faturamento, fonte: "dna" };

  const relatorio = db.vendasSetoresEstimadas?.find((item) => item.competencia === mes);
  if (!relatorio || (relatorio.periodoAte && relatorio.periodoAte !== ultimoDiaDoMes(mes))) return null;
  const estimativa = relatorio.setores.find(({ restaurante_id }) => restaurante_id === setor);
  if (!receitaValida(estimativa?.valor)) return null;
  const classificadas = relatorio.setores.reduce((total, item) => total + item.unidades, 0);
  const consideraTodosOsItens = classificadas === relatorio.unidadesNoArquivo - (relatorio.unidadesExcluidas ?? 0);
  const parcial = Boolean(relatorio.relatorioParcial || relatorio.periodoAte || relatorio.itensPendentes?.length ||
    !consideraTodosOsItens || vendas.coberturaSalao !== "integral");
  return { competencia: mes, valor: estimativa.valor, fonte: parcial ? "estimativa_parcial" : "estimativa" };
}

export function competenciasEncerradasBaseAnual(mesSelecionado: string, mesAtual: string): string[] {
  if (!competencia.safeParse(mesSelecionado).success || !competencia.safeParse(mesAtual).success) return [];
  const corte = mesSelecionado < mesAtual ? mesSelecionado : mesAtual;
  const [ano, mes] = corte.split("-").map(Number);
  if (!anoBase.safeParse(ano).success) return [];
  return Array.from({ length: 12 }, (_, indice) =>
    new Date(Date.UTC(ano, mes - 13 + indice, 1)).toISOString().slice(0, 7),
  );
}

function operacaoValida(db: FonteMensal, setor: string) {
  return setor !== "a-vila" && db.restaurantes.some((r) => r.id === setor && !r.grupo);
}

export function baseAnualPrecificacao(
  db: FonteMensal, setor: string, mesSelecionado: string, mesAtual: string,
): BaseAnualPrecificacao | null {
  if (!operacaoValida(db, setor)) return null;
  const encerradas = competenciasEncerradasBaseAnual(mesSelecionado, mesAtual);
  const meses = encerradas.map((mes) => valorDoMes(db, setor, mes)).filter((mes) => mes !== null);
  return meses.length
    ? { inicio: encerradas[0], fim: encerradas[encerradas.length - 1], meses, valor: mediaCentavos(meses) }
    : null;
}

export function baseEfetivaPrecificacao(
  db: DadosBasePrecificacao, setor: string, mesSelecionado: string, mesAtual: string,
): BaseEfetivaPrecificacao | null {
  const automatica = baseAnualPrecificacao(db, setor, mesSelecionado, mesAtual);
  if (automatica) return { modo: "automatica", ...automatica };
  if (!operacaoValida(db, setor)) return null;
  const legada = basePrecificacaoSchema.safeParse(db.basesPrecificacao?.find(({ restaurante_id }) => restaurante_id === setor));
  return legada.success && legada.data.modo !== "mensal" ? legada.data : null;
}

export function dnaParaPrecificacao(db: DadosBasePrecificacao, dna: DNA, mesAtual = competenciaAtual()): DNA {
  const base = baseEfetivaPrecificacao(db, dna.restaurante_id, dna.competencia, mesAtual);
  return { ...dna, faturamento: base?.valor ?? 0 };
}
