import { describe, expect, it } from "vitest";
import { preparoPendente } from "../src/components/readiness";
import { criarBase } from "../src/lib/storage/seed";
import type { Canal, Produto } from "../src/lib/types";
import { entradaPreco } from "../src/lib/dna";

describe("filtros de pendências", () => {
  it("usa o custo da competência e identifica preços e quantidades pendentes", () => {
    const db = criarBase();
    db.insumos.push({
      id: "farinha",
      restaurante_id: "bora",
      nome: "Farinha",
      quantidade: 1,
      unidade: "kg",
      rendimento: 100,
      preco: 1000,
      historicoPrecos: {
        "2026-10": {
          preco: 0,
          precoPendente: true,
          quantidade: 1,
          unidade: "kg",
          rendimento: 100,
        },
        "2026-11": {
          preco: 1000,
          quantidade: 1,
          unidade: "kg",
          rendimento: 100,
        },
      },
    });
    const produto: Produto = {
      id: "pao",
      restaurante_id: "bora",
      nome: "Pão",
      rendimento: 1,
      embalagem: 0,
      itens: [{ insumo_id: "farinha", quantidade: 100, perda: 0 }],
    };
    expect(preparoPendente(db, "2026-10", produto)).toBe(true);
    expect(preparoPendente(db, "2026-11", produto)).toBe(false);
    expect(
      preparoPendente(db, "2026-11", {
        ...produto,
        itens: [{ ...produto.itens[0], confirmar: true }],
      }),
    ).toBe(true);
    expect(preparoPendente(db, "2026-11", { ...produto, pendente: true })).toBe(
      true,
    );
    expect(preparoPendente(db, "2026-11", { ...produto, itens: [] })).toBe(
      true,
    );
  });
});

it("mantém o CMV do canal renomeado e isola pendências de outro canal", () => {
  const db = criarBase();
  db.insumos.push(
    { id: "base", restaurante_id: "bora", nome: "Base", quantidade: 1, unidade: "un", rendimento: 100, preco: 300 },
    { id: "entrega", restaurante_id: "bora", nome: "Insumo de entrega", quantidade: 1, unidade: "un", rendimento: 100, preco: 100 },
    { id: "cortesia", restaurante_id: "bora", nome: "Cortesia", quantidade: 1, unidade: "un", rendimento: 100, preco: 0, precoPendente: true },
  );
  const produto: Produto = {
    id: "p", restaurante_id: "bora", nome: "Produto", rendimento: 1, embalagem: 0,
    itens: [
      { insumo_id: "base", quantidade: 1, perda: 0 },
      { insumo_id: "entrega", quantidade: 1, perda: 0, canal: "Delivery" },
      { insumo_id: "cortesia", quantidade: 1, perda: 0, canal: "Salão" },
    ],
  };
  const entrega: Canal = {
    id: "entrega", restaurante_id: "bora", competencia: "2026-11",
    nome: "Entrega", escopo: "Delivery", taxas: [], custoUnidade: 0, embalagem: null,
  };
  const salao: Canal = { ...entrega, nome: "Salão", escopo: undefined };
  expect(preparoPendente(db, "2026-11", produto, false, entrega)).toBe(false);
  expect(preparoPendente(db, "2026-11", produto, false, salao)).toBe(true);
  const dna = { id: "dna", restaurante_id: "bora", competencia: "2026-11",
    faturamento: 1, tipoFaturamento: "meta" as const, fixos: [], imposto: 0, margem: 0 };
  expect(Number(entradaPreco(dna, entrega, produto, db.insumos).cmvIngredientes)).toBe(400);
});
