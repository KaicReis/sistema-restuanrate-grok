import { describe, it, expect } from "vitest";
import {
  alterarVencimentoCompra,
  compraDeReferencia,
  confirmarCompra,
  prepararLinha,
  referenciaDaLinha,
  registrarPagamentoCompra,
  sugerirInsumo,
  type Compra,
} from "../src/lib/purchases";
import { criarBase } from "../src/lib/storage/seed";
import { migrar } from "../src/lib/storage/migrate";
import { validarBackup } from "../src/lib/storage";
import { insumosMes } from "../src/lib/v2";
import { mesclarDados } from "../src/lib/import-data";
import { resumirFluxoCaixa } from "../src/lib/fluxo-caixa";
const note = (id: string, op: string): Compra => ({
  id,
  restaurante_id: op,
  fornecedor: "Mercado",
  data: "2026-11-14",
  itens: [
    {
      nome: "Tomate teste",
      quantidade: 2,
      unidade: "kg",
      valorUnitario: 10,
      total: 20,
    },
  ],
});
describe("compras e importação", () => {
  it("confirma uma vez e atualiza preço mensal em centavos", () => {
    const db = migrar(criarBase()),
      n = note("n", "bar");
    confirmarCompra(db, n);
    const i = db.insumos.find((i) => i.nome === "Tomate teste")!;
    expect(i.preco).toBe(2000);
    expect(
      insumosMes(db, "2026-11").find((x) => x.id === i.id)?.quantidade,
    ).toBe(2);
    expect(() => confirmarCompra(db, n)).toThrow();
    expect(() => validarBackup(db)).not.toThrow();
    expect(sugerirInsumo(db, "bar", "TOMATE TESTE")).toBe(i.id);
  });
  it("recusa insumo de outra operação", () => {
    const db = migrar(criarBase()),
      n = note("n", "bar");
    n.itens[0].insumo_id = db.insumos.find(
      (i) => i.restaurante_id !== "bar",
    )!.id;
    expect(() => confirmarCompra(db, n)).toThrow();
  });
  it("não sobrescreve o preço atual ao lançar mês antigo", () => {
    const db = migrar(criarBase());
    confirmarCompra(db, note("a", "bar"));
    const i = db.insumos.find((i) => i.nome === "Tomate teste")!;
    const old = note("b", "bar");
    old.data = "2026-10-10";
    old.itens[0] = {
      ...old.itens[0],
      insumo_id: i.id,
      total: 10,
      valorUnitario: 5,
    };
    confirmarCompra(db, old);
    expect(i.preco).toBe(2000);
    expect(i.historicoPrecos?.["2026-10"].preco).toBe(1000);
  });
  it("não duplica a chave fiscal nem a conta a pagar ao reler a nota", () => {
    const db = criarBase();
    const chave = "29261101234567000190550010000001231000000010";
    const n = { ...note("original", "bar"), chave };
    confirmarCompra(db, n, false, "2026-11-30");
    expect(() => confirmarCompra(db, { ...n, id: "outro-id", chave: "NFe" + chave }, false, "2026-11-30"))
      .toThrow("Compra já confirmada");
    expect(db.compras).toHaveLength(1);
    expect(db.movimentosCaixa).toHaveLength(1);
  });
  it("registra pagamento efetuado sem exigir vencimento e não duplica a baixa", () => {
    const db = criarBase();
    const compra = { ...note("avista", "bar"), desconto: 1.23, totalNota: 18.77 };
    confirmarCompra(db, compra);
    const hoje = "2026-12-01";
    expect(() => registrarPagamentoCompra(db, compra.id, "2026-11-31", hoje)).toThrow(/data de pagamento/);
    expect(() => registrarPagamentoCompra(db, compra.id, "2026-12-02", hoje)).toThrow(/data de pagamento/);
    expect(db.movimentosCaixa ?? []).toHaveLength(0);
    registrarPagamentoCompra(db, compra.id, "2026-11-14", hoje);
    registrarPagamentoCompra(db, compra.id, "2026-11-14", hoje);
    expect(() => registrarPagamentoCompra(db, compra.id, "2026-11-15", hoje)).toThrow(/já tem um pagamento/);
    expect(() => alterarVencimentoCompra(db, compra.id, "2026-12-15")).toThrow(/já foi paga/);
    const movimentos = validarBackup(JSON.parse(JSON.stringify(db))).movimentosCaixa ?? [];
    expect(movimentos).toHaveLength(1);
    expect(movimentos[0]).toMatchObject({
      compra_id: compra.id, situacao: "realizado", data: "2026-11-14", valorCentavos: 1877,
    });
    expect(movimentos[0].vencimento).toBeUndefined();
    expect(resumirFluxoCaixa([], movimentos, ["bar"], "2026-11", hoje)).toMatchObject({
      saldoRealizado: null, realizados: { saida: 1877 }, previstos: { saida: 0 },
    });
  });
  it("baixa a conta da compra já agendada com a mesma identidade e vencimento", () => {
    const db = criarBase();
    const compra = note("agendada", "bar");
    confirmarCompra(db, compra, false, "2026-12-03");
    const id = db.movimentosCaixa![0].id;
    registrarPagamentoCompra(db, compra.id, "2026-11-30", "2026-12-01");
    expect(db.movimentosCaixa).toEqual([expect.objectContaining({
      id, compra_id: compra.id, vencimento: "2026-12-03", data: "2026-11-30",
      situacao: "realizado", valorCentavos: 2000,
    })]);
    expect(() => validarBackup(db)).not.toThrow();
  });
  it("identifica o resumo da mesma NF-e e distingue documento comercial de numeração idêntica", () => {
    const db = criarBase();
    const chave = "29261101234567000190550010000001231000000010";
    const n = { ...note("detalhada", "bar"), chave, totalNota: 20 };
    const resumo = { ...n, id: "resumo", chave: undefined, itens: [],
      originais: { registro: "resumo-documento", numeroDocumento: "123", tipo: "NF-e" } };
    db.compras = [resumo];
    expect(() => confirmarCompra(db, n)).toThrow("Compra já confirmada");
    resumo.originais.tipo = "Pré-venda";
    confirmarCompra(db, n);
    expect(db.compras).toHaveLength(2);
  });
  it("recalcula por fatia apenas com uma contagem conhecida da nova embalagem", () => {
    const db = criarBase();
    const primeira = note("primeira", "bar");
    primeira.itens[0] = { nome: "Queijo 2,27 kg 160 FATIAS", quantidade: 1, unidade: "kg",
      unidadeComercial: "PC", conteudo: 2.27, valorUnitario: 98.96, total: 98.96 };
    confirmarCompra(db, primeira);
    const i = db.insumos.at(-1)!;
    const igual = note("igual", "bar");
    igual.itens[0] = { nome: "Queijo", quantidade: 2, unidade: "kg", unidadeComercial: "PC",
      conteudo: 2.27, valorUnitario: 112, total: 224, insumo_id: i.id };
    confirmarCompra(db, igual);
    expect(i.unidadesNaCompra).toBe(320);
    const diferente = note("diferente", "bar");
    diferente.itens[0] = { ...igual.itens[0], conteudo: 3 };
    const antes = structuredClone(db);
    expect(() => confirmarCompra(db, diferente)).toThrow(/fatias por embalagem/);
    expect(db).toEqual(antes);
    diferente.itens[0].unidadesPorEmbalagem = 180;
    confirmarCompra(db, diferente);
    expect(i.unidadesNaCompra).toBe(360);
    expect(i.preco / i.unidadesNaCompra!).toBeCloseTo(11200 / 180);
  });
  it("usa o rendimento vigente na data da compra retroativa", () => {
    const db = criarBase();
    const chave = "teste-rendimento";
    const outubro = { preco: 1000, quantidade: 1, unidade: "kg" as const, rendimento: 100 };
    const novembro = { ...outubro, rendimento: 80 };
    db.insumos.push({ id: chave, nome: "Tomate teste", restaurante_id: "bar", ...novembro,
      historicoPrecos: { "2026-10": outubro, "2026-11": novembro } });
    const n = note("retroativa", "bar");
    n.data = "2026-10-15";
    n.itens[0].insumo_id = chave;
    confirmarCompra(db, n);
    expect(insumosMes(db, "2026-10").find((i) => i.id === chave)?.rendimento).toBe(100);
    expect(insumosMes(db, "2026-11").find((i) => i.id === chave)?.rendimento).toBe(80);
  });
  it("revisa conteúdo declarado diferente e não aplica conversão de caixa a unidade", () => {
    const db = criarBase();
    const n = note("caixa", "bar");
    n.itens[0] = { nome: "Pão 36UN", codigo: "123", quantidade: 1, unidade: "un", unidadeComercial: "CX",
      conteudo: 36, valorUnitario: 72, total: 72 };
    confirmarCompra(db, n);
    const id = db.insumos.at(-1)!.id;
    const base = { ...n.itens[0], conteudo: undefined };
    expect(prepararLinha(db, "bar", n, { ...base, nome: "Pão 24UN" })).toMatchObject({
      insumo_id: id, conteudo: 24, conversaoPendente: true,
    });
    expect(prepararLinha(db, "bar", n, { ...base, nome: "Pão", unidadeComercial: "UN" })).toMatchObject({
      insumo_id: id, conteudo: 1, conversaoPendente: false,
    });
  });
  it("preserva decimais do XML e recupera o lote real até a competência exibida", () => {
    const db = criarBase();
    const n = note("precisa", "bar");
    n.itens[0] = { ...n.itens[0], quantidade: 3.0947, valorUnitario: 48.4812345679, total: 150.03 };
    confirmarCompra(db, n);
    const i = db.insumos.at(-1)!;
    expect(i.preco / i.quantidade / 100).toBeCloseTo(48.4812345679, 10);
    expect(() => validarBackup(JSON.parse(JSON.stringify(db)))).not.toThrow();
    expect(compraDeReferencia(db, i, "2026-10")).toBeUndefined();
    const referencia = compraDeReferencia(db, i, "2026-11")!;
    expect(referenciaDaLinha(referencia.linha)).toEqual({ quantidade: 3.0947, preco: 15003 });
    const linhaLegada = { ...n.itens[0], insumo_id: i.id, quantidade: 3.094, valorUnitario: 48.48, total: 150 };
    db.compras = [{ ...n, itens: [linhaLegada] }];
    expect(compraDeReferencia(db, { ...i, preco: 14_999_712, quantidade: 3094 }, "2026-11")?.linha)
      .toEqual(linhaLegada);
  });
  it("recusa data inexistente, totais divergentes e nenhuma linha selecionada", () => {
    for (const mutate of [
      (n: Compra) => (n.data = "2026-02-30"),
      (n: Compra) => (n.itens[0].total = 500),
      (n: Compra) => (n.itens[0].ignorar = true),
    ]) {
      const db = migrar(criarBase()),
        n = note("n", "bar");
      mutate(n);
      expect(() => confirmarCompra(db, n)).toThrow();
    }
  });
  it("mescla backups e arquiva versões integrais nos conflitos", () => {
    const a = migrar(criarBase()),
      b = structuredClone(a);
    b.restaurantes[0].nome = "Editado";
    confirmarCompra(b, note("n", "bar"));
    const merged = mesclarDados(a, b);
    expect(merged.restaurantes[0].nome).toBe("Editado");
    expect(merged.compras).toHaveLength(1);
    expect(merged.importacoes).toHaveLength(2);
    expect(() => validarBackup(merged)).not.toThrow();
  });
});
