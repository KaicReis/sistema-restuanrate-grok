import { describe, expect, it } from "vitest";
import { decodificarOfx, importarDebitosOfx, lerDebitosOfx } from "../src/lib/extrato-ofx";
import { resumirFluxoCaixa } from "../src/lib/fluxo-caixa";
import { validarBackup } from "../src/lib/storage";
import { criarBase } from "../src/lib/storage/seed";

function transacao(id: string, valor: string, data = "20261130234800[-3:BRT]") {
  return `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${data}<TRNAMT>${valor}<FITID>${id}<NAME>Café &amp; Cia<MEMO>Pix debitado</STMTTRN>`;
}

function sgml(linhas: string, conta = "conta-1", moeda = "BRL") {
  return `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nCHARSET:1252\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>${moeda}<BANKACCTFROM><BANKID>0000<BRANCHID>1<ACCTID>${conta}<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST>${linhas}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
}

describe("extrato bancário OFX", () => {
  it("lê SGML com acentos, centavos exatos e data de lançamento; deixa créditos de fora", async () => {
    const texto = sgml(transacao("p1", "-321.1700") + transacao("entrada", "430.99") + transacao("", "-0.04"));
    const bytes = Uint8Array.from(Buffer.from(texto, "latin1"));
    const { debitos, incompletos } = await lerDebitosOfx(decodificarOfx(bytes.buffer));
    expect(debitos).toEqual([{ id: expect.stringMatching(/^ofx-[a-f0-9]{64}$/), data: "2026-11-30", valorCentavos: 32117, descricao: "Café & Cia · Pix debitado" }]);
    expect(incompletos).toBe(1);
  });

  it("identifica a mesma transação em XML ou OFX sobreposto, e distingue outra conta", async () => {
    const sg = await lerDebitosOfx(sgml(transacao("p1", "-12.04")));
    const xml = `<?xml version="1.0" encoding="UTF-8"?><OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL</CURDEF><BANKACCTFROM><BANKID>0000</BANKID><BRANCHID>1</BRANCHID><ACCTID>conta-1</ACCTID></BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20261130</DTPOSTED><TRNAMT>-12.04</TRNAMT><FITID>p1</FITID><MEMO>Pix outro texto</MEMO></STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const repetido = await lerDebitosOfx(xml);
    const outra = await lerDebitosOfx(sgml(transacao("p1", "-12.04"), "conta-2"));
    expect(repetido.debitos[0].id).toBe(sg.debitos[0].id);
    expect(outra.debitos[0].id).not.toBe(sg.debitos[0].id);
    expect((await lerDebitosOfx(sgml(transacao("p1", "-12.04").repeat(2)))).debitos).toHaveLength(1);
    await expect(lerDebitosOfx(sgml(transacao("p1", "-12.04") + transacao("p1", "-12.05")))).rejects.toThrow(/mesmo identificador/);
  });

  it("registra apenas a seleção categorizada na operação e impede duplicação entre operações", async () => {
    const db = criarBase();
    const hoje = "2026-12-02";
    const { debitos } = await lerDebitosOfx(sgml(transacao("p1", "-12.04") + transacao("p2", "-32.10")));
    const selecao = { ...debitos[0], categoria: "Outras saídas" as const };
    expect(() => importarDebitosOfx(db, "a-vila", "2026-11", hoje, [selecao])).toThrow(/operação/);
    expect(() => importarDebitosOfx(db, "bora", "2026-12", hoje, [selecao])).toThrow(/competência/);
    expect(db.movimentosCaixa ?? []).toHaveLength(0);
    importarDebitosOfx(db, "bora", "2026-11", hoje, [selecao]);
    expect(() => importarDebitosOfx(db, "bar", "2026-11", hoje, [selecao])).toThrow(/já está no fluxo/);
    const movimentos = validarBackup(db).movimentosCaixa ?? [];
    expect(movimentos).toEqual([{ ...selecao, restaurante_id: "bora", tipo: "saida", situacao: "realizado" }]);
    expect(resumirFluxoCaixa([], movimentos, ["bora"], "2026-11", hoje).realizados.saida).toBe(1204);
  });

  it("recusa moeda estrangeira e extrato sem identidade da conta; não inventa datas ou arredonda débitos", async () => {
    await expect(lerDebitosOfx(sgml(transacao("f1", "-1.01"), "c1", "USD"))).rejects.toThrow(/BRL/);
    await expect(lerDebitosOfx(sgml(transacao("f1", "-1.01"), ""))).rejects.toThrow(/conta/);
    expect(await lerDebitosOfx(sgml(transacao("f1", "-1.005") + transacao("f2", "-1", "20261131")))).toEqual({ debitos: [], incompletos: 2 });
  });
});
