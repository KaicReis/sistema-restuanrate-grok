import { migrar } from "./migrate";
import { precoCardapioNoCanal } from "../dna";
import type { Database, DNA, Canal } from "../types";
export const competenciaAtual = () =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Bahia",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
export function novoDNA(restaurante_id: string, competencia: string): DNA {
  return {
    id: crypto.randomUUID(),
    restaurante_id,
    competencia,
    faturamento: 0,
    tipoFaturamento: "meta",
    fixos: [],
    imposto: 10,
    margem: 30,
  };
}
export function novosCanais(
  restaurante_id: string,
  competencia: string,
): Canal[] {
  return ["Salão", "Retirada", "Delivery próprio", "Aplicativo"].map(
    (nome) => ({
      id: crypto.randomUUID(),
      restaurante_id,
      competencia,
      nome,
      taxas: [],
      custoUnidade: 0,
      embalagem: null,
    }),
  );
}
export function preencherPrecosCardapio(db: Database, restauranteId: string, mes: string) {
  if (restauranteId === "a-vila" || mes < "2026-11") return;
  const canais = db.canais.filter((c) => c.restaurante_id === restauranteId && c.competencia === mes);
  const produtos = db.produtos.filter((p) => p.restaurante_id === restauranteId && p.precoCardapio !== undefined);
  for (const canal of canais) {
    for (const produto of produtos) {
      const valor = precoCardapioNoCanal(produto, canal);
      if (valor === undefined || db.precos.some((p) => p.produto_id === produto.id && p.canal_id === canal.id)) continue;
      db.precos.push({
        id: crypto.randomUUID(),
        restaurante_id: restauranteId,
        produto_id: produto.id,
        canal_id: canal.id,
        valor,
      });
    }
  }
}
export function criarBase(): Database {
  return migrar({
    version: 1,
    restaurantes: [
      { id: "a-vila", nome: "A Vila", regime: "Simples" },
      { id: "nativos", nome: "Nativo’s Sushi", regime: "Simples" },
      { id: "bora", nome: "Bora Burguer’s", regime: "Simples" },
    ],
    dnas: [],
    canais: [],
    insumos: [],
    produtos: [],
    precos: [],
  });
}
export function historicoVila(): DNA {
  return {
    ...novoDNA("a-vila", "2025-04"),
    historico: true,
    imposto: 0,
    faturamento: 14000000,
    fixos: [
      ["Pessoal", "Funcionários", 28500, "operacional"],
      ["Ocupação", "Aluguel", 7500, "operacional"],
      ["Dívidas", "Cheque fornecedor", 5000, "amortizacao"],
      ["Utilidades", "Água", 300, "operacional"],
      ["Utilidades", "Energia", 1200, "operacional"],
      ["Utilidades", "Internet", 300, "operacional"],
      ["Transporte", "Carro", 3000, "operacional"],
      ["Serviços", "Contador", 600, "operacional"],
      ["Pessoal", "Alimentação funcionários", 5000, "operacional"],
    ].map(([categoria, descricao, valor, natureza]) => ({
      id: crypto.randomUUID(),
      categoria: String(categoria),
      descricao: String(descricao),
      valor: Number(valor) * 100,
      natureza: natureza as "operacional" | "amortizacao",
    })),
  };
}
