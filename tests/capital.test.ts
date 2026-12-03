import { describe, it, expect } from "vitest";
import { calcularCapital, despesasRecorrentesCapital, type Capital } from "../src/lib/capital";
import { novoDNA } from "../src/lib/storage/seed";
import type { Database } from "../src/lib/types";
const base: Capital = {
  restaurante_id: "bar",
  competencia: "2026-11",
  faturamento: 10000000,
  compras: 3000000,
  fornecedores: 10,
  estoqueDias: 20,
  fixos: 1500000,
  aluguel: 300000,
  reserva: 500000,
  pagamentos: [
    { nome: "PIX", percentual: 50, dias: 0 },
    { nome: "Crédito", percentual: 50, dias: 30 },
  ],
};
describe("capital de giro", () => {
  it("herda despesas configuradas e leva o aluguel em conta uma única vez", () => {
    const db: Database = {
      version: 2,
      restaurantes: [{ id: "bora", nome: "Bora", regime: "Simples" }],
      dnas: [{
        ...novoDNA("bora", "2026-11"),
        fixosConfigurados: true,
        fixos: [
          { id: "equipe", categoria: "Pessoal", descricao: "Equipe", natureza: "operacional", valor: 434_655 },
          { id: "rateio-aluguel", categoria: "Aluguel", descricao: "Aluguel", natureza: "operacional", valor: 175_000 },
        ],
      }],
      alugueis: [{ competencia: "2026-11", valor: 175_000, regra: "fixo", percentuais: { bora: 100 } }],
      canais: [], insumos: [], produtos: [], precos: [],
    };
    expect(despesasRecorrentesCapital(db, "bora", "2026-12")).toEqual({ fixos: 434_655, aluguel: 175_000 });
    expect(despesasRecorrentesCapital(db, "bora", "2026-10")).toEqual({ fixos: undefined, aluguel: undefined });
  });

  it("pondera PMR e inclui aluguel e reserva em centavos", () => {
    const r = calcularCapital(base);
    expect(r.pmr).toBe(15);
    expect(r.pme).toBe(20);
    expect(r.pmp).toBe(10);
    expect(r.ciclo).toBe(25);
    expect(r.diario).toBe(160000);
    expect(r.necessario).toBe(4500000);
  });
  it("converte estoque em reais para dias", () => {
    expect(
      calcularCapital({
        ...base,
        estoqueDias: undefined,
        estoqueReais: 2000000,
      }).pme,
    ).toBe(20);
  });
  it("não apresenta resultado incompleto e aceita prazo zero", () => {
    expect(
      calcularCapital({ ...base, fixos: undefined }).necessario,
    ).toBeNull();
    expect(calcularCapital({ ...base, fornecedores: 0 }).pmp).toBe(0);
  });
  it("recusa mix incompleto e valores não finitos", () => {
    expect(
      calcularCapital({
        ...base,
        pagamentos: [{ nome: "PIX", percentual: 50, dias: 0 }],
      }).necessario,
    ).toBeNull();
    expect(calcularCapital({ ...base, reserva: NaN }).necessario).toBeNull();
  });
  it("calcula sem faturamento e aceita compras zero com o estoque informado em dias", () => {
    const r = calcularCapital({ ...base, faturamento: undefined, compras: 0 });
    expect(r.pme).toBe(20);
    expect(r.necessario).toBe(2000000);
    expect(calcularCapital({
      ...base, compras: 0, estoqueDias: undefined, estoqueReais: 2000000,
    }).necessario).toBeNull();
  });
  it("mantém reserva quando ciclo é negativo", () => {
    expect(calcularCapital({ ...base, fornecedores: 90 }).necessario).toBe(
      500000,
    );
  });
  it("distingue vazio e zero e prioriza estoque em dias", () => {
    expect(
      calcularCapital({ ...base, reserva: undefined }).necessario,
    ).toBeNull();
    expect(
      calcularCapital({ ...base, estoqueDias: 0, estoqueReais: 9999999 }).pme,
    ).toBe(0);
  });

  it("reaproveita estoque zero e prazo confirmado sem estimar o mix de recebimentos", () => {
    const resultado = calcularCapital({
      restaurante_id: "bora", competencia: "2026-11",
      compras: 248_464, fixos: 434_655, aluguel: 175_000,
      fornecedores: 7, estoqueDias: 0, estoqueEstimado: true,
      pagamentos: [{ nome: "Débito", percentual: 52.35, dias: 1.75 }],
    });
    expect(resultado).toMatchObject({
      pme: 0, pmp: 7, pmr: null, ciclo: null, necessario: null, necessarioSemReserva: null,
      pendentes: ["Reserva de segurança", "Mix de pagamentos completo (100%) e prazos"],
    });
    expect(resultado.diario).toBeCloseTo(28_603.966666);
  });

  it("calcula o ciclo e o valor antes da reserva sem presumir reserva zero", () => {
    const resultado = calcularCapital({ ...base, reserva: undefined });
    expect(resultado).toMatchObject({
      pmr: 15, pme: 20, pmp: 10, ciclo: 25, diario: 160_000,
      necessarioSemReserva: 4_000_000, necessario: null, pendentes: ["Reserva de segurança"],
    });
    expect(calcularCapital({ ...base, reserva: undefined, fornecedores: 90 })).toMatchObject({
      ciclo: -55, necessarioSemReserva: 0, necessario: null,
    });
  });
});
