import { expect, it } from "vitest";
import { calcularCMV, custoReceita, fichaNoCanal } from "../src/lib/dna";
import { pendenciasFicha } from "../src/lib/pendencias-ficha";
import { criarBase, novosCanais } from "../src/lib/storage/seed";
import type { Insumo, ItemFicha, Produto, ReceitaCasa } from "../src/lib/types";
import { insumosMes } from "../src/lib/v2";

const cheddar: Insumo = {
  id: "cheddar", nome: "Queijo cheddar", restaurante_id: "bora", unidade: "kg",
  quantidade: 1, preco: 3600, rendimento: 100,
};
const oleo: Insumo = {
  id: "oleo", nome: "Óleo de soja", restaurante_id: "bora", unidade: "L",
  quantidade: 1, preco: 600, rendimento: 100,
};
const insumo = (id: string): ItemFicha => ({ insumo_id: id, quantidade: 10, perda: 0 });
const receita = (id: string, nome: string, itens: ItemFicha[]): ReceitaCasa => ({
  id, nome, itens, restaurante_id: "bora", rendimento: 100, perda: 0, unidade: "g",
});
const usarReceita = (id: string): ItemFicha => ({ ...insumo(""), receita_id: id, unidade: "g" });
const xSalada: Produto = {
  id: "x-salada", nome: "X Salada", restaurante_id: "bora", rendimento: 1, embalagem: 0,
  itens: [{ ...insumo("cheddar"), unidade: "un", quantidade: 1 }, usarReceita("maionese")],
};

it("expõe o insumo e o caminho da receita que bloqueiam o custo na competência escolhida", () => {
  const base = receita("base", "Base da maionese", [insumo("oleo")]);
  const maionese = receita("maionese", "Maionese verde", [usarReceita("base")]);
  const receitas = [maionese, base];
  const db = criarBase();
  db.insumos = [cheddar, {
    ...oleo, historicoPrecos: {
      "2026-11": { quantidade: 1, rendimento: 100, unidade: "L", preco: 0, precoPendente: true },
      "2026-12": { quantidade: 1, rendimento: 100, unidade: "L", preco: 600 },
    },
  }];

  expect(pendenciasFicha(xSalada, insumosMes(db, "2026-11"), receitas)).toEqual([
    { caminho: ["X Salada", "Queijo cheddar"], mensagem: expect.stringContaining("fatias") },
    { caminho: ["X Salada", "Maionese verde", "Base da maionese", "Óleo de soja"], mensagem: expect.stringContaining("preço de compra") },
  ]);

  db.insumos[0] = { ...cheddar, unidadesNaCompra: 30 };
  const dezembro = insumosMes(db, "2026-12");
  expect(pendenciasFicha(xSalada, dezembro, receitas)).toEqual([]);
  expect(calcularCMV(xSalada, dezembro, receitas)).toBeGreaterThan(0);
});

it("respeita a aplicação por canal e usa o vínculo do Salão após renomeá-lo", () => {
  const [salao, , delivery] = novosCanais("bora", "2026-12");
  const mesas = { ...salao, nome: "Mesas", escopo: "Salão" };
  const prato = { ...xSalada, itens: [insumo("cheddar"), { ...insumo("oleo"), canal: "Salão" }] };
  const insumos = [{ ...cheddar, preco: 0 }, { ...oleo, precoPendente: true }];

  expect(pendenciasFicha(prato, insumos, [], mesas)).toEqual([
    { caminho: ["X Salada", "Óleo de soja"], mensagem: expect.stringContaining("preço de compra") },
  ]);
  expect(pendenciasFicha(prato, insumos, [], delivery)).toEqual([]);
  expect(calcularCMV(fichaNoCanal(prato, delivery), insumos)).toBe(0);
  expect(pendenciasFicha({ ...prato, itens: [prato.itens[1]] }, insumos, [], delivery)).toEqual([
    { caminho: ["X Salada"], mensagem: expect.stringContaining("pelo menos um insumo") },
  ]);
});

it("identifica rendimento, perdas, confirmação, unidade e vínculos inválidos", () => {
  const molho = {
    ...receita("molho", "Molho", []), pendente: true, rendimento: 0, perda: 100,
  };
  const ficha = {
    ...xSalada,
    itens: [
      { ...insumo("cheddar"), unidade: "ml" as const, confirmar: true },
      { ...insumo("oleo"), quantidade: 0, perda: -1 },
      { ...usarReceita("molho"), unidade: "un" as const },
      insumo(""),
    ],
  };
  expect(pendenciasFicha(ficha, [cheddar, { ...oleo, restaurante_id: "bar" }], [molho])).toEqual([
    { caminho: ["X Salada", "Queijo cheddar"], mensagem: expect.stringContaining("Confirme") },
    { caminho: ["X Salada", "Queijo cheddar"], mensagem: expect.stringContaining("unidade ml") },
    { caminho: ["X Salada", "Item 2"], mensagem: expect.stringContaining("quantidade") },
    { caminho: ["X Salada", "Item 2"], mensagem: expect.stringContaining("perda adicional") },
    { caminho: ["X Salada", "Item 2"], mensagem: expect.stringContaining("Insumo não encontrado") },
    { caminho: ["X Salada", "Molho"], mensagem: expect.stringContaining("compatível com o rendimento") },
    { caminho: ["X Salada", "Molho"], mensagem: expect.stringContaining("Revise e salve") },
    { caminho: ["X Salada", "Molho"], mensagem: expect.stringContaining("rendimento maior") },
    { caminho: ["X Salada", "Molho"], mensagem: expect.stringContaining("perda do preparo") },
    { caminho: ["X Salada", "Molho"], mensagem: expect.stringContaining("Adicione") },
    { caminho: ["X Salada", "Item 4"], mensagem: expect.stringContaining("Selecione") },
  ]);
});

it("reconhece ciclo que volta ao rascunho mesmo fora da lista de receitas disponíveis", () => {
  const maionese = receita("maionese", "Maionese verde", [usarReceita("base")]);
  const base = receita("base", "Base da maionese", [usarReceita("maionese")]);
  expect(pendenciasFicha(maionese, [], [base])).toEqual([
    { caminho: ["Maionese verde", "Base da maionese", "Maionese verde"], mensagem: expect.stringContaining("referência a si mesma") },
  ]);
  expect(() => custoReceita(maionese, [], [maionese, base])).toThrow("circular");
});

it("permite sub-receita comum em ramos independentes e preserva insumo histórico válido", () => {
  const base = receita("base", "Base da maionese", [insumo("oleo")]);
  const maionese = receita("maionese", "Maionese verde", [usarReceita("base")]);
  const aioli = receita("aioli", "Aioli", [usarReceita("base")]);
  const ficha = { ...xSalada, itens: [usarReceita("maionese"), usarReceita("aioli")] };
  const insumos = [{ ...oleo, arquivado: true }];
  expect(pendenciasFicha(ficha, insumos, [maionese, aioli, base])).toEqual([]);
  expect(calcularCMV(ficha, insumos, [maionese, aioli, base])).toBeGreaterThan(0);
});
