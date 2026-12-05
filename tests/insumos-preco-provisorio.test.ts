import { describe, expect, it } from "vitest";
import { confirmarCompra, type Compra } from "../src/lib/purchases";
import { validarBackup } from "../src/lib/storage";
import { criarBase } from "../src/lib/storage/seed";
import type { Insumo, PrecoHistoricoInsumo } from "../src/lib/types";
import { insumosMes, precoHistoricoVigente, precoInsumoAposEdicao, urlReferenciaMercado } from "../src/lib/v2";

const fonte = { loja: "Mercado de teste", url: "https://example.com/produto", data: "2026-12-05" };
const custo = { preco: 2500, quantidade: 500, unidade: "g", rendimento: 100 } as const;
const dezembro = "2026-12";
const provisorio: PrecoHistoricoInsumo = { ...custo, referenciaMercado: fonte };

function cadastro() {
  const db = criarBase();
  const insumo: Insumo = {
    ...custo,
    id: "insumo-teste",
    restaurante_id: "bora",
    nome: "Insumo de teste",
    historicoPrecos: { [dezembro]: { ...provisorio } },
  };
  db.insumos.push(insumo);
  return { db, insumo };
}

describe("fonte do preço provisório do insumo", () => {
  it("seleciona a fonte vigente sem criar um campo de topo nem antecipar o preço", () => {
    const { db, insumo } = cadastro();
    const em = (mes: string) => insumosMes(db, mes).find((i) => i.id === insumo.id)!;
    expect(em("2026-11").precoPendente).toBe(true);
    expect(precoHistoricoVigente(em("2026-11"), "2026-11")).toBeUndefined();
    expect(precoHistoricoVigente(em("2027-01"), "2027-01")?.referenciaMercado).toEqual(fonte);
    expect(em("2027-01")).not.toHaveProperty("referenciaMercado");
    expect(em("2027-01").preco).toBe(custo.preco);
    const salvo = validarBackup(JSON.parse(JSON.stringify(db)));
    expect(salvo.insumos.find((i) => i.id === insumo.id)?.historicoPrecos?.[dezembro]).toEqual(provisorio);
  });

  it("mantém a fonte ao ajustar rendimento ou fatias e remove ao substituir o custo", () => {
    expect(precoInsumoAposEdicao(provisorio, custo)).toEqual(provisorio);
    expect(precoInsumoAposEdicao(provisorio, { ...custo, rendimento: 90, unidadesNaCompra: 10 }))
      .toMatchObject({ rendimento: 90, unidadesNaCompra: 10, referenciaMercado: fonte });
    for (const alteracao of [{ preco: 2600 }, { quantidade: 400 }, { unidade: "kg" }, { precoPendente: true }] as const) {
      expect(precoInsumoAposEdicao(provisorio, { ...custo, ...alteracao })).not.toHaveProperty("referenciaMercado");
    }
  });

  it.each([["2026-12-10", 25], ["2027-01-10", 30]])("dá precedência à compra real de %s a partir da sua competência", (data, total) => {
    const { db, insumo } = cadastro();
    const compra: Compra = {
      id: "nota-real",
      restaurante_id: "bora",
      fornecedor: "Fornecedor",
      data,
      itens: [{ nome: insumo.nome, insumo_id: insumo.id, quantidade: 500, unidade: "g", valorUnitario: total / 500, total }],
    };
    confirmarCompra(db, compra);
    const atual = precoHistoricoVigente(insumo, "2027-01");
    expect(atual?.referenciaMercado).toBeUndefined();
    expect(atual?.preco).toBe(total * 100);
    expect(precoHistoricoVigente(insumo, dezembro)?.referenciaMercado)
      .toEqual(data.startsWith(dezembro) ? undefined : fonte);
    expect(insumo).not.toHaveProperty("referenciaMercado");
    expect(() => validarBackup(db)).not.toThrow();
  });

  it("aceita apenas URL HTTPS sem credenciais e uma data de consulta válida", () => {
    const { db, insumo } = cadastro();
    expect(urlReferenciaMercado(fonte.url)).toBe(fonte.url);
    for (const url of ["javascript:alert(1)", "http://example.com", "//example.com", "https://conta:senha@example.com", "https://"]) {
      expect(urlReferenciaMercado(url)).toBeUndefined();
      insumo.historicoPrecos![dezembro] = { ...custo, referenciaMercado: { ...fonte, url } };
      expect(() => validarBackup(db)).toThrow("Referência de mercado inválida");
    }
    insumo.historicoPrecos![dezembro] = { ...custo, referenciaMercado: { ...fonte, data: "2026-02-30" } };
    expect(() => validarBackup(db)).toThrow("Referência de mercado inválida");
    insumo.historicoPrecos![dezembro] = { ...provisorio, preco: 0, precoPendente: true };
    expect(() => validarBackup(db)).toThrow("Referência de mercado inválida");
  });
});
