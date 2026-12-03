import { describe, expect, it } from "vitest";
import {
  compararRepassesInfinitePay,
  lerRepassesInfinitePayCsv,
  LIMITE_CSV_REPASSES,
} from "../src/lib/repasses-infinitepay";

const cabecalho = 'Infinite ID;Data da Venda;Nº da Parcela;"Recebido (R$)";Status;Data do Depósito;Número único de liquidação (NuLiquid)';
const arquivo = (...linhas: string[]) => [cabecalho, ...linhas].join("\r\n");

describe("conferência de repasses da InfinitePay", () => {
  it("agrupa depósitos pelas datas bancárias, inclusive vendas de outro mês e uma liquidação com várias vendas", () => {
    const relatorio = lerRepassesInfinitePayCsv("\uFEFF" + arquivo(
      'venda-1;30/10/2026 18:30;1;"108,99";Depositado;03/11/2026;repasse-1',
      'venda-2;01/11/2026 12:30;1;"4.37";DEPOSITADO;2026-11-03;repasse-1',
      'venda-2;01/11/2026 12:30;2;"12,34";Depositado;04/11/2026;repasse-2',
      'venda-3;02/11/2026 12:30;1;;Pendente;;',
    ));
    expect(relatorio).toEqual({
      depositos: [
        { data: "2026-11-03", valorCentavos: 11336, linhas: 2 },
        { data: "2026-11-04", valorCentavos: 1234, linhas: 1 },
      ], naoDepositadas: 1,
    });
    const comparacao = compararRepassesInfinitePay(relatorio, [
      { data: "2026-11-03", valorCentavos: 10899 }, { data: "2026-11-03", valorCentavos: 437 },
      { data: "2026-11-04", valorCentavos: 1234 }, { data: "2026-10-31", valorCentavos: 500 },
    ], "2026-11");
    expect(comparacao).toMatchObject({ conciliados: 2, relatorioCentavos: 12570, extratoCentavos: 12570 });
    expect(comparacao.dias.map((d) => d.situacao)).toEqual(["conciliado", "conciliado"]);
  });

  it("expõe igualdade, diferenças exatas e ausências, sem compensar entre dias", () => {
    const relatorio = lerRepassesInfinitePayCsv(arquivo(
      'v1;01/11/2026 12:00;1;"50,01";Depositado;05/11/2026;repasse-1',
      'v2;07/11/2026 12:00;1;50;Depositado;08/11/2026;repasse-2',
      'v3;07/11/2026 12:00;1;50;Depositado;09/11/2026;repasse-3',
      'v4;30/11/2026 12:00;1;50;Depositado;01/12/2026;repasse-4',
    ));
    const resultado = compararRepassesInfinitePay(relatorio, [
      { data: "2026-11-05", valorCentavos: 5001 }, { data: "2026-11-08", valorCentavos: 4999 },
      { data: "2026-11-10", valorCentavos: 5001 },
    ], "2026-11");
    expect(resultado).toEqual({
      dias: [
        { data: "2026-11-05", relatorioCentavos: 5001, extratoCentavos: 5001, situacao: "conciliado" },
        { data: "2026-11-08", relatorioCentavos: 5000, extratoCentavos: 4999, situacao: "divergente" },
        { data: "2026-11-09", relatorioCentavos: 5000, extratoCentavos: null, situacao: "so-relatorio" },
        { data: "2026-11-10", relatorioCentavos: null, extratoCentavos: 5001, situacao: "so-extrato" },
      ], conciliados: 1, relatorioCentavos: 15001, extratoCentavos: 15001, depositosForaDaCompetencia: 1,
    });
  });

  it("valida colunas, data, duplicidade individual e valor em centavos", () => {
    const linha = 'v1;01/11/2026;1;"50,01";Depositado;05/11/2026;grupo';
    expect(() => lerRepassesInfinitePayCsv(arquivo(linha, linha))).toThrow(/parcela repetida/);
    expect(() => lerRepassesInfinitePayCsv(arquivo(linha.replace("05/11/2026", "31/11/2026")))).toThrow(/data válida/);
    expect(() => lerRepassesInfinitePayCsv(arquivo(linha.replace("50,01", "58,222")))).toThrow(/duas casas/);
    expect(() => lerRepassesInfinitePayCsv(arquivo(linha).replace("Recebido (R$)", "Valor bruto (R$)"))).toThrow(/falta a coluna/);
    expect(() => lerRepassesInfinitePayCsv("a".repeat(LIMITE_CSV_REPASSES + 1))).toThrow(/até 5 MB/);
  });

  it("mostra ausência de dados de um lado mesmo com valor zero confirmado no outro", () => {
    const relatorio = lerRepassesInfinitePayCsv(arquivo('v1;01/11/2026;1;0;Depositado;02/11/2026;grupo'));
    expect(compararRepassesInfinitePay(relatorio, [], "2026-11")).toEqual({
      dias: [{ data: "2026-11-02", relatorioCentavos: 0, extratoCentavos: null, situacao: "so-relatorio" }],
      conciliados: 0, relatorioCentavos: 0, extratoCentavos: null, depositosForaDaCompetencia: 0,
    });
  });
});
