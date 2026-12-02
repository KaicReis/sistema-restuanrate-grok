import type { Database } from "./types";
import { coberturaSalaoAnotai, inicioSalaoAnotai, totalizarVendasAnotai, type FaturamentoConsolidado } from "./vendas-anotai";
import type { CanalVenda } from "./vendas-setor-canal";

export function resumoVendas(db: Pick<Database, "vendasAnotai" | "vendasSetorCanal">, mes: string, setor: string) {
  const vendas = db.vendasAnotai ?? [];
  const venda = vendas.find((item) => item.competencia === mes);
  const matriz = db.vendasSetorCanal?.find((item) => item.competencia === mes);
  const registro = matriz?.desatualizada ? undefined : matriz;
  const coberturaSalao: FaturamentoConsolidado["coberturaSalao"] = venda
    ? coberturaSalaoAnotai(venda, inicioSalaoAnotai(vendas)) : "ausente";
  const periodoAte = registro?.periodoAte ?? venda?.periodoAte;
  const parcial = Boolean(periodoAte || coberturaSalao !== "integral");
  const linhasDetalhadas = registro?.linhas.filter((linha) => {
    const setorCorreto = setor === "a-vila" || linha.restaurante_id === setor;
    return setorCorreto && (linha.canal !== "salao" || coberturaSalao !== "ausente");
  });
  const totalDetalhado = linhasDetalhadas && (setor === "a-vila" || linhasDetalhadas.length > 0)
    ? linhasDetalhadas.reduce((total, linha) => total + linha.subtotal, 0)
    : undefined;
  const total = totalDetalhado ?? (setor === "a-vila" && venda ? totalizarVendasAnotai(venda).subtotal : null);
  return { venda, registro, matrizDesatualizada: matriz?.desatualizada === true, coberturaSalao, periodoAte, parcial, total, totalDetalhado };
}

export function selecionarLinhasVendas(
  registro: NonNullable<ReturnType<typeof resumoVendas>["registro"]>,
  setor: string,
  canais: readonly CanalVenda[],
  coberturaSalao: ReturnType<typeof resumoVendas>["coberturaSalao"],
) {
  return registro.linhas.filter((item) => item.restaurante_id === setor &&
    canais.includes(item.canal) && (item.canal !== "salao" || coberturaSalao !== "ausente"));
}
