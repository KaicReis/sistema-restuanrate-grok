import type { CustoFixo, Database, DNA } from "./types";

export function fixoOperacionalProprio(fixo: CustoFixo) {
  return fixo.natureza === "operacional" && fixo.id !== "rateio-aluguel";
}

export function fixosOperacionaisVigentes(db: Pick<Database, "dnas">, restauranteId: string, mes: string) {
  let vigente: DNA | undefined;
  for (const dna of db.dnas) {
    if (dna.restaurante_id !== restauranteId || dna.competencia > mes ||
        (dna.historico && dna.competencia !== mes) ||
        (vigente && dna.competencia <= vigente.competencia)) continue;
    // Registros antigos com itens operacionais já representam uma configuração.
    if (dna.fixosConfigurados || dna.fixos.some(fixoOperacionalProprio)) vigente = dna;
  }
  if (!vigente) return undefined;
  return { competencia: vigente.competencia, fixos: vigente.fixos.filter(fixoOperacionalProprio) };
}
