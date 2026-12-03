import { describe, expect, it } from "vitest";
import { decodificarOfx, importarDebitosOfx, lerDebitosOfx, movimentosPorIdOfx, sugerirComprasOfx } from "../src/lib/extrato-ofx";
import { resumirFluxoCaixa } from "../src/lib/fluxo-caixa";
import { alterarVencimentoCompra, registrarPagamentoCompra, type Compra } from "../src/lib/purchases";
import { validarBackup } from "../src/lib/storage";
import { criarBase } from "../src/lib/storage/seed";

function transacao(id: string, valor: string, data = "20261130234800[-3:BRT]") {
  return `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${data}<TRNAMT>${valor}<FITID>${id}<NAME>Café &amp; Cia<MEMO>Pix debitado</STMTTRN>`;
}

function sgml(linhas: string, conta = "conta-1", moeda = "BRL") {
  return `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nCHARSET:1252\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>${moeda}<BANKACCTFROM><BANKID>0000<BRANCHID>1<ACCTID>${conta}<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST>${linhas}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
}

const hoje = "2026-12-02";
function nota(id: string, detalhes: Partial<Compra> = {}): Compra {
  return {
    id, restaurante_id: "bora", fornecedor: "Distribuidora Aurora de Alimentos Ltda.",
    data: "2026-11-30", totalNota: 321.17, itens: [],
    originais: { registro: "resumo-documento", numeroDocumento: "2030" },
    ...detalhes,
  };
}

function debito(codigo: string, detalhes: Partial<Awaited<ReturnType<typeof lerDebitosOfx>>["debitos"][number]> = {}) {
  return {
    id: `ofx-${codigo.repeat(64)}`, data: "2026-11-30", valorCentavos: 32117,
    descricao: "PIX enviado", ...detalhes,
  };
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

  it("reconhece repasses InfinitePay pela descrição original em UTF-8 apesar do cabeçalho 1252", async () => {
    const credito = (id: string, nome: string, memo: string) =>
      `<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261130<TRNAMT>91.23<FITID>${id}<NAME>${nome}<MEMO>${memo}</STMTTRN>`;
    const repasse = credito("cr1", "Vendas", "Depósito InfinitePay");
    const arquivo = new TextEncoder().encode(sgml(
      repasse + repasse + credito("pix", "Pix", "Depósito InfinitePay") +
      credito("outro-banco", "Vendas", "Depósito de outro banco") + transacao("deb1", "-91.23"),
    ));
    const extrato = await lerDebitosOfx(decodificarOfx(arquivo.buffer));
    expect(extrato.debitos).toHaveLength(1);
    expect(extrato.creditosInfinitePay).toEqual([{
      id: expect.stringMatching(/^ofx-[a-f0-9]{64}$/),
      descricao: "Vendas · Depósito InfinitePay", valorCentavos: 9123, data: "2026-11-30",
    }]);
    expect(extrato.incompletos).toBe(0);
  });
});

describe("conciliação de débitos OFX com compras", () => {
  it("sugere a única nota de mesma data e valor mesmo para um Pix genérico, respeitando a operação", () => {
    const db = criarBase();
    db.compras = [nota("certa"), nota("outra-operacao", { restaurante_id: "bar" }), nota("centavo-diferente", { totalNota: 321.18 })];
    const linha = debito("a");
    expect(sugerirComprasOfx(db, "bora", [linha]).sugestoes.get(linha.id))
      .toMatchObject({ compra: { id: "certa" }, motivo: "mesmo-dia", pago: false });
    expect(sugerirComprasOfx(db, "nativos", [linha]).sugestoes.size).toBe(0);
    const reserva = { ...linha, descricao: "Vendas guardadas · Rende Mais" };
    expect(sugerirComprasOfx(db, "bora", [reserva]).sugestoes.size).toBe(0);
  });

  it("aceita fornecedor ou CNPJ reconhecível dos sete dias anteriores e não usa vencimento como data de pagamento", () => {
    const db = criarBase();
    db.compras = [nota("fav", { data: "2026-11-23", emitente: "12.345.678/0001-90" })];
    alterarVencimentoCompra(db, "fav", "2026-11-30");
    const linha = debito("a");
    expect(sugerirComprasOfx(db, "bora", [linha]).sugestoes.size).toBe(0);
    for (const descricao of ["Pix DISTRIBUIDORA AURORA DE ALIMENTOS", "Pix 12.345.678/0001-90", "PGTO 12345678000190"]) {
      expect(sugerirComprasOfx(db, "bora", [{ ...linha, descricao }]).sugestoes.get(linha.id))
        .toMatchObject({ compra: { id: "fav" }, motivo: "fornecedor" });
    }
    const oitoDias = { ...linha, data: "2026-12-01", descricao: "Pix Distribuidora Aurora de Alimentos" };
    expect(sugerirComprasOfx(db, "bora", [oitoDias]).sugestoes.size).toBe(0);
    db.compras[0].data = "2026-11-25";
    expect(sugerirComprasOfx(db, "bora", [oitoDias]).sugestoes.has(oitoDias.id)).toBe(true);
    expect(sugerirComprasOfx(db, "bora", [{ ...linha, descricao: "Pix ALIMENTOS" }]).sugestoes.size).toBe(0);
  });

  it("deixa sem sugestão múltiplos documentos, múltiplos débitos e possível pagamento separado já registrado", () => {
    const db = criarBase();
    db.compras = [nota("primeira"), nota("segunda")];
    const linha = debito("a");
    const outraLinha = debito("b");
    expect(sugerirComprasOfx(db, "bora", [linha])).toEqual({
      sugestoes: new Map(), ambiguos: new Set([linha.id]),
    });
    db.compras.pop();
    expect(sugerirComprasOfx(db, "bora", [linha, outraLinha])).toEqual({
      sugestoes: new Map(), ambiguos: new Set([linha.id, outraLinha.id]),
    });
    expect(() => importarDebitosOfx(db, "bora", "2026-11", hoje, [
      { ...linha, compraId: "primeira" },
    ], [linha, outraLinha])).toThrow(/correspondência/);

    importarDebitosOfx(db, "bora", "2026-11", hoje, [{ ...outraLinha, categoria: "Fornecedores" }]);
    expect(sugerirComprasOfx(db, "bora", [linha])).toEqual({
      sugestoes: new Map(), ambiguos: new Set([linha.id]),
    });
  });

  it("converte previsto no único pagamento e preserva identidade, vencimento e o ID do OFX no backup", () => {
    const db = criarBase();
    db.compras = [nota("previsao")];
    alterarVencimentoCompra(db, "previsao", "2026-12-03");
    const anterior = db.movimentosCaixa![0];
    const linha = debito("a");
    importarDebitosOfx(db, "bora", "2026-11", hoje, [{ ...linha, compraId: "previsao" }]);
    const movimentos = validarBackup(db).movimentosCaixa ?? [];
    expect(movimentos).toEqual([{
      ...anterior, data: linha.data, situacao: "realizado", extratoOfxId: linha.id,
    }]);
    expect(movimentosPorIdOfx(movimentos).get(linha.id)?.id).toBe(anterior.id);
    expect(resumirFluxoCaixa([], movimentos, ["bora"], "2026-11", hoje).realizados.saida).toBe(32117);
    expect(resumirFluxoCaixa([], movimentos, ["bora"], "2026-12", hoje).previstos.saida).toBe(0);
    expect(() => importarDebitosOfx(db, "bar", "2026-11", hoje, [{ ...linha, categoria: "Fornecedores" }]))
      .toThrow(/já está no fluxo/);
  });

  it("concilia pagamento já baixado sem alterar sua data, seu valor, vencimento ou descrição", () => {
    const db = criarBase();
    db.compras = [nota("paga", { data: "2026-11-22" })];
    alterarVencimentoCompra(db, "paga", "2026-11-28");
    registrarPagamentoCompra(db, "paga", "2026-11-30", hoje);
    const anterior = { ...db.movimentosCaixa![0] };
    const linha = debito("a");
    expect(sugerirComprasOfx(db, "bora", [linha]).sugestoes.get(linha.id)).toMatchObject({ pago: true });
    expect(sugerirComprasOfx(db, "bora", [{ ...linha, data: "2026-11-22" }]).sugestoes.size).toBe(0);
    expect(sugerirComprasOfx(db, "bora", [{ ...linha, valorCentavos: 32118 }]).sugestoes.size).toBe(0);
    importarDebitosOfx(db, "bora", "2026-11", hoje, [{ ...linha, compraId: "paga" }]);
    expect(db.movimentosCaixa).toEqual([{ ...anterior, extratoOfxId: linha.id }]);
    expect(sugerirComprasOfx(db, "bora", [debito("b")]).sugestoes.size).toBe(0);
  });

  it("não lança parte do lote quando o vínculo muda e permite vincular depois de revisar novamente", () => {
    const db = criarBase();
    db.compras = [nota("atual")];
    const linha = debito("a");
    const separada = debito("b", { valorCentavos: 9000 });
    expect(() => importarDebitosOfx(db, "bora", "2026-11", hoje, [
      { ...separada, categoria: "Fornecedores" },
      { ...linha, compraId: "anterior" },
    ])).toThrow(/vínculo sugerido mudou/);
    expect(db.movimentosCaixa ?? []).toHaveLength(0);
    importarDebitosOfx(db, "bora", "2026-11", hoje, [{ ...linha, compraId: "atual" }]);
    expect(db.movimentosCaixa).toEqual([expect.objectContaining({
      compra_id: "atual", extratoOfxId: linha.id, valorCentavos: 32117, situacao: "realizado",
    })]);
  });
});
