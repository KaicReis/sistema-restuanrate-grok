import { expect, it } from "vitest";
import { cotarCombo, type Combo } from "../src/lib/combos";
import { novoDNA } from "../src/lib/storage/seed";
import type { Canal, Database, Produto } from "../src/lib/types";
import { validarBackup } from "../src/lib/storage";

it("calcula quantidades, embalagem única e preço avulso do combo", () => {
  const restaurante_id = "bora";
  const competencia = "2026-11";
  const canal: Canal = { id: "salao", restaurante_id, competencia, nome: "Salão", taxas: [], custoUnidade: 25, embalagem: 80 };
  const produto = (id: string): Produto => ({
    id, nome: id, restaurante_id, rendimento: 1, embalagem: 50,
    itens: [{ insumo_id: "base", quantidade: 1, perda: 0 }],
  });
  const db: Database = {
    version: 2, receitas: [], alugueis: [], restaurantes: [{ id: restaurante_id, nome: "Bora", regime: "Simples" }],
    dnas: [novoDNA(restaurante_id, competencia)],
    basesPrecificacao: [{ restaurante_id, modo: "manual", valor: 100_000 }],
    canais: [canal], insumos: [
      { id: "base", nome: "Base", restaurante_id, unidade: "un", quantidade: 1, preco: 400, rendimento: 100 },
      { id: "pote", nome: "Embalagem", restaurante_id, unidade: "un", quantidade: 1, preco: 100, rendimento: 100 },
    ],
    produtos: [produto("lanche"), produto("batata")],
    precos: ["lanche", "batata"].map((produto_id) => ({ id: produto_id, restaurante_id, produto_id, canal_id: canal.id, valor: 1000 })),
  };
  db.produtos[1].itens.push({ insumo_id: "pote", quantidade: 1, perda: 0 });
  const combo: Combo = {
    id: "combo", nome: "Combo 1", restaurante_id, canal: canal.nome,
    itens: [{ produto_id: "lanche", quantidade: 2 }, { produto_id: "batata", quantidade: 1 }],
    preco: 2500,
  };
  db.combos = [combo];
  expect(validarBackup(db).combos).toEqual([combo]);
  const duplo = { ...combo, itens: [{ produto_id: "lanche", quantidade: 2 }] };
  expect(validarBackup({ ...db, combos: [duplo] }).combos).toEqual([duplo]);
  expect(cotarCombo(db, duplo, canal).avulsos).toBe(2000);
  const cotacao = cotarCombo(db, combo, canal);
  expect(cotacao.custo.toNumber()).toBe(1485);
  expect(cotacao.avulsos).toBe(3000);
  expect(cotacao.minimo.viavel).toBe(true);
  expect(cotarCombo(db, { ...combo, embalagem: 60 }, canal).custo.toNumber()).toBe(1285);
  db.insumos.push(
    { id: "caixa", nome: "Caixa", categoria: "embalagem", restaurante_id, unidade: "un", quantidade: 50, preco: 13990, rendimento: 100 },
    { id: "papel", nome: "Papel acoplado", categoria: "embalagem", restaurante_id, unidade: "un", quantidade: 500, preco: 7960, rendimento: 100 },
  );
  const embalado = {
    ...combo,
    embalagens: [{ insumo_id: "caixa", quantidade: 1 }, { insumo_id: "papel", quantidade: 2 }],
  };
  expect(validarBackup({ ...db, combos: [embalado] }).combos).toEqual([embalado]);
  expect(cotarCombo(db, embalado, canal).custo.toNumber()).toBe(1536.64);
  expect(() => validarBackup({ ...db, combos: [{ ...embalado, embalagem: 60 }] })).toThrow(/Combo inválido/);
  expect(() => validarBackup({ ...db, combos: [{ ...combo, embalagens: [{ insumo_id: "base", quantidade: 1 }] }] })).toThrow(/Combo inválido/);
  db.produtos[1].pendente = true;
  expect(() => cotarCombo(db, combo, canal)).toThrow(/batata/);
  db.produtos[1].restaurante_id = "outra";
  expect(() => validarBackup(db)).toThrow();
});

function montarComboComEscolha() {
  const restaurante_id = "bora";
  const competencia = "2026-12";
  const canal: Canal = { id: "salao", restaurante_id, competencia, nome: "Salão", taxas: [], custoUnidade: 25, embalagem: null };
  const tabelas = [
    { id: "chicken", nome: "Chicken", custo: 450, embalagem: 150, avulso: 1800 },
    { id: "x-burguer", nome: "X Burguer 2.0", custo: 570, embalagem: 0, avulso: 1500 },
    { id: "batata", nome: "Batata", custo: 100, embalagem: 0, avulso: 600 },
    { id: "refri", nome: "Refrigerante em lata", custo: 550, embalagem: 0, avulso: 800 },
  ];
  const db: Database = {
    version: 2, receitas: [], alugueis: [], restaurantes: [{ id: restaurante_id, nome: "Bora", regime: "Simples" }],
    dnas: [novoDNA(restaurante_id, competencia)], canais: [canal],
    basesPrecificacao: [{ restaurante_id, modo: "manual", valor: 100_000 }],
    insumos: tabelas.map(({ id, nome, custo }) => ({ id, nome, restaurante_id, unidade: "un", quantidade: 1, preco: custo, rendimento: 100 })),
    produtos: tabelas.map(({ id, nome, embalagem }) => ({
      id, nome, restaurante_id, rendimento: 1, embalagem, itens: [{ insumo_id: id, quantidade: 1, perda: 0 }],
    })),
    precos: tabelas.map(({ id, avulso }) => ({ id, restaurante_id, produto_id: id, canal_id: canal.id, valor: avulso })),
  };
  const combo: Combo = {
    id: "dupla", nome: "Bora Dupla", restaurante_id, canal: "Salão", preco: 3000,
    itens: [{ produto_id: "batata", quantidade: 1 }, { produto_id: "refri", quantidade: 1 }],
    escolha: { quantidade: 2, produto_ids: ["x-burguer", "chicken"] },
  };
  return { db, combo, canal };
}

it("permite repetir escolhas e protege custo, preço mínimo e margem com a opção mais cara", () => {
  const { db, combo, canal } = montarComboComEscolha();
  const cotacao = cotarCombo(db, combo, canal);

  expect(cotacao.produtoReferencia).toEqual({ id: "chicken", nome: "Chicken" });
  expect(cotacao.custo.toNumber()).toBe(1875);
  expect(cotacao.minimo).toMatchObject({ viavel: true, precoMinimo: 3125 });
  expect(cotacao.margem).toMatchObject({ margem: 0.275, contribuicao: 825 });
  // Os preços avulsos seguem a combinação mais barata, independentemente do custo.
  expect(cotacao.avulsos).toBe(4400);

  const apenasEscolhas = cotarCombo(db, { ...combo, itens: [] }, canal);
  expect(apenasEscolhas.custo.toNumber()).toBe(1225);
  expect(apenasEscolhas.avulsos).toBe(3000);
});

it("aplica a embalagem da ficha na comparação e a desconsidera com embalagem do combo", () => {
  const { db, combo, canal } = montarComboComEscolha();

  const manual = cotarCombo(db, { ...combo, embalagem: 75 }, canal);
  expect(manual.produtoReferencia?.id).toBe("x-burguer");
  expect(manual.custo.toNumber()).toBe(1890);

  db.insumos.push({
    id: "papel", restaurante_id: "bora", nome: "Papel", categoria: "embalagem",
    unidade: "un", quantidade: 1, preco: 175, rendimento: 100,
  });
  const chicken = db.produtos.find(({ id }) => id === "chicken")!;
  chicken.itens.push({ insumo_id: "papel", quantidade: 1, perda: 0, canal: "Salão" });
  expect(cotarCombo(db, combo, canal).custo.toNumber()).toBe(1925);
  const vinculada = cotarCombo(db, { ...combo, embalagens: [{ insumo_id: "papel", quantidade: 1 }] }, canal);
  expect(vinculada.produtoReferencia?.id).toBe("x-burguer");
  expect(vinculada.custo.toNumber()).toBe(1990);
});

it("mantém a cotação sem preço avulso e indica qualquer opção cujo custo está pendente", () => {
  const { db, combo, canal } = montarComboComEscolha();
  db.precos = db.precos.filter(({ produto_id }) => produto_id !== "x-burguer");
  expect(cotarCombo(db, combo, canal)).toMatchObject({
    avulsos: null, minimo: { viavel: true }, margem: { margem: 0.275 },
  });

  db.insumos.find(({ id }) => id === "x-burguer")!.precoPendente = true;
  expect(() => cotarCombo(db, combo, canal)).toThrow(/X Burguer 2\.0/);
});

it("usa o preço de cardápio do canal quando falta um preço avulso salvo", () => {
  const { db, combo, canal } = montarComboComEscolha();
  const burguer = db.produtos.find(({ id }) => id === "x-burguer")!;
  const salvo = db.precos.find(({ produto_id }) => produto_id === burguer.id)!;
  db.precos = db.precos.filter((preco) => preco !== salvo);
  burguer.precoCardapio = 1700;
  expect(cotarCombo(db, combo, canal).avulsos).toBe(4800);

  burguer.precoCardapioCanal = "Delivery próprio";
  expect(cotarCombo(db, combo, canal).avulsos).toBeNull();

  burguer.precoCardapioCanal = "Salão";
  db.precos.push(salvo);
  expect(cotarCombo(db, combo, canal).avulsos).toBe(4400);
});
