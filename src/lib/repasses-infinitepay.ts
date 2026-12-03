import { centavosCsv, dataCsv, indiceColunaCsv, lerArquivoCsv } from "./vendas-setor-canal";

export const LIMITE_CSV_REPASSES = 5 * 1024 * 1024;

type RepassePorDia = { data: string; valorCentavos: number; linhas: number };
export type RelatorioRepassesInfinitePay = { depositos: RepassePorDia[]; naoDepositadas: number };
export type CreditoRepasse = { data: string; valorCentavos: number };
type SituacaoRepasse = "so-extrato" | "so-relatorio" | "conciliado" | "divergente";

export function lerRepassesInfinitePayCsv(texto: string): RelatorioRepassesInfinitePay {
  if (texto.length > LIMITE_CSV_REPASSES) throw new Error("Escolha um CSV da InfinitePay de até 5 MB.");
  const arquivo = "CSV da InfinitePay";
  const { nomes, registros } = lerArquivoCsv(texto, arquivo);
  const colunaData = indiceColunaCsv(nomes, "Data do Depósito", arquivo);
  const colunaValor = indiceColunaCsv(nomes, "Recebido (R$)", arquivo);
  const colunaStatus = indiceColunaCsv(nomes, "Status", arquivo);
  const colunaId = nomes.indexOf("infinite id");
  const colunaParcela = nomes.indexOf("nº da parcela");
  const vistos = new Set<string>();
  const porDia = new Map<string, RepassePorDia>();
  let naoDepositadas = 0;

  for (const { campos, numero } of registros) {
    if (campos[colunaStatus].toLocaleLowerCase("pt-BR") !== "depositado") {
      naoDepositadas++;
      continue;
    }
    const local = `${arquivo}, linha ${numero}`;
    const data = dataCsv(campos[colunaData], local);
    const valorCentavos = centavosCsv(campos[colunaValor], local);
    if (colunaId >= 0 && campos[colunaId]) {
      const chave = JSON.stringify([campos[colunaId], colunaParcela >= 0 ? campos[colunaParcela] : ""]);
      if (vistos.has(chave)) throw new Error(`${local}: venda ou parcela repetida no relatório.`);
      vistos.add(chave);
    }
    const dia = porDia.get(data) ?? { data, valorCentavos: 0, linhas: 0 };
    dia.valorCentavos += valorCentavos;
    if (!Number.isSafeInteger(dia.valorCentavos)) throw new Error(`${local}: total do dia acima do limite aceito.`);
    dia.linhas++;
    porDia.set(data, dia);
  }

  return { depositos: [...porDia.values()], naoDepositadas };
}

export function compararRepassesInfinitePay(
  relatorio: RelatorioRepassesInfinitePay,
  creditos: readonly CreditoRepasse[],
  mes: string,
) {
  const csv = new Map<string, number>();
  const ofx = new Map<string, number>();
  let depositosForaDaCompetencia = 0;
  for (const deposito of relatorio.depositos) {
    if (deposito.data.startsWith(`${mes}-`)) csv.set(deposito.data, deposito.valorCentavos);
    else depositosForaDaCompetencia += deposito.linhas;
  }
  for (const credito of creditos) {
    if (!credito.data.startsWith(`${mes}-`)) continue;
    const total = (ofx.get(credito.data) ?? 0) + credito.valorCentavos;
    if (!Number.isSafeInteger(total)) throw new Error("Total de repasses do extrato acima do limite aceito.");
    ofx.set(credito.data, total);
  }

  const dias = [...new Set([...csv.keys(), ...ofx.keys()])].sort().map((data) => {
    const relatorioCentavos = csv.get(data) ?? null;
    const extratoCentavos = ofx.get(data) ?? null;
    const situacao: SituacaoRepasse = relatorioCentavos === null ? "so-extrato"
      : extratoCentavos === null ? "so-relatorio"
        : relatorioCentavos === extratoCentavos ? "conciliado" : "divergente";
    return { data, relatorioCentavos, extratoCentavos, situacao };
  });
  const conciliados = dias.filter((dia) => dia.situacao === "conciliado").length;
  const relatorioCentavos = csv.size ? [...csv.values()].reduce((total, valor) => total + valor, 0) : null;
  const extratoCentavos = ofx.size ? [...ofx.values()].reduce((total, valor) => total + valor, 0) : null;
  if ((relatorioCentavos !== null && !Number.isSafeInteger(relatorioCentavos)) ||
      (extratoCentavos !== null && !Number.isSafeInteger(extratoCentavos)))
    throw new Error("Total de repasses da competência acima do limite aceito.");
  return { dias, conciliados, relatorioCentavos, extratoCentavos, depositosForaDaCompetencia };
}
