import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Restaurantes } from "../src/components/cadastros";
import { Context, type AppContext } from "../src/components/context";
import { DNAEditor, duplicarConfiguracaoDNA } from "../src/components/dna";
import { Money } from "../src/components/ui";
import { novoDNA, novosCanais } from "../src/lib/storage/seed";
import type { Database, DNA, Insumo, Restaurante } from "../src/lib/types";

const mes = "2026-12";
const restaurante: Restaurante = { id: "bora", nome: "Bora Burguer’s", regime: "Simples" };
const insumo: Insumo = {
  id: "bora-insumo",
  nome: "Insumo de exemplo",
  restaurante_id: restaurante.id,
  unidade: "kg",
  quantidade: 1,
  preco: 2000,
  rendimento: 100,
};

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

function base(dna = novoDNA(restaurante.id, mes)): Database {
  return {
    version: 2, restaurantes: [restaurante], dnas: [dna], canais: [], produtos: [], precos: [],
    insumos: [insumo, { ...insumo, id: "bora-arquivado", arquivado: true }, { ...insumo, id: "seed-bora-i0" }],
  };
}

function renderizar(pagina: typeof DNAEditor | typeof Restaurantes) {
  const db = base();
  const contexto: AppContext = {
    db, dna: db.dnas[0], restaurante, mes, filtro: "todos",
    atualizar: () => true, ir: () => {}, selecionar: () => {}, avisar: () => {},
  };
  return renderToStaticMarkup(createElement(Context.Provider, { value: contexto }, createElement(pagina)));
}

it("mantém o zero válido no campo obrigatório de faturamento do DNA mensal", () => {
  const html = renderizar(DNAEditor);
  const campo = html.match(/<input[^>]*name="faturamento"[^>]*>/)?.[0];
  expect(campo).toContain('required=""');
  expect(campo).toContain('value="0"');
});

it("distingue um valor monetário zerado de um valor ausente no formulário", () => {
  const zerado = renderToStaticMarkup(createElement(Money, { name: "custo", value: 0 }));
  const ausente = renderToStaticMarkup(createElement(Money, { name: "custo" }));
  expect(zerado).toContain('value="0"');
  expect(ausente).toContain('value=""');
});

it("identifica separadamente os insumos ativos e arquivados no cadastro da operação", () => {
  const html = renderizar(Restaurantes);
  expect(html).toContain("1 insumo ativo");
  expect(html).toContain("2 arquivados");
});

it("duplica a configuração sem transportar resultados realizados ou substituir os canais do destino", () => {
  const destino = "2027-01";
  const origem: DNA = {
    ...novoDNA(restaurante.id, mes), faturamento: 800000, tipoFaturamento: "realizado",
    cmvReal: 0, variaveisReais: 90000, margem: 27, imposto: 8,
  };
  const db = base(origem);
  const [salao, retirada] = novosCanais(restaurante.id, mes);
  retirada.recebimentos = [{ id: "origem-pix", forma: "Pix", percentual: 0, dias: 0 }];
  const [destinoSalao] = novosCanais(restaurante.id, destino);
  destinoSalao.nome = "Atendimento na mesa";
  destinoSalao.escopo = "Salão";
  destinoSalao.taxas = [{ id: "taxa-destino", descricao: "Taxa revisada", percentual: 4.5 }];
  db.canais = [salao, retirada, destinoSalao];
  const anterior = structuredClone(db);

  duplicarConfiguracaoDNA(db, origem, destino);

  expect(db.dnas[0]).toEqual(anterior.dnas[0]);
  const copia = db.dnas[1];
  expect(copia).toMatchObject({ competencia: destino, faturamento: 0, tipoFaturamento: "meta", margem: 27, imposto: 8 });
  expect(copia).not.toHaveProperty("cmvReal");
  expect(copia).not.toHaveProperty("variaveisReais");
  expect(db.canais.slice(0, 3)).toEqual(anterior.canais);
  expect(db.canais.filter((c) => c.competencia === destino)).toHaveLength(2);
  const retiradaCopiada = db.canais.find((c) => c.competencia === destino && c.nome === "Retirada");
  expect(retiradaCopiada?.recebimentos?.[0]).toMatchObject({ forma: "Pix", percentual: 0, dias: 0 });
  expect(retiradaCopiada?.recebimentos?.[0].id).not.toBe("origem-pix");
  const gravado = structuredClone(db);
  expect(() => duplicarConfiguracaoDNA(db, origem, destino)).toThrow("Já existe um DNA");
  expect(db).toEqual(gravado);
});

it("mantém a meta e a configuração explícita de fixos zerados ao duplicar para um mês anterior", () => {
  const origem = { ...novoDNA(restaurante.id, mes), faturamento: 500000, fixosConfigurados: true };
  const db = base(origem);
  duplicarConfiguracaoDNA(db, origem, "2026-11");
  expect(db.dnas[1]).toMatchObject({ faturamento: 500000, tipoFaturamento: "meta", fixos: [], fixosConfigurados: true });
});
