import Decimal from "decimal.js";
import type { Canal, Database, DNA, Insumo, Produto, ReceitaCasa, Unidade } from "./types";
Decimal.set({ precision: 32 });
export interface EntradaDNA {
  faturamentoReferencia: number;
  custosFixosOperacionais: number;
  variaveis: number;
  impostos: number;
  margem: number;
  cmvIngredientes: number | Decimal;
  embalagem?: number;
  custoFixoUnidade?: number;
}
export type ResultadoDNA =
  | {
      viavel: true;
      percentualFixos: number;
      cmvMaximoPercentual: number;
      markup: number;
      precoMinimo: number;
    }
  | { viavel: false; motivo: string };
// Valores monetários em centavos; taxas em decimais (0,30 = 30%).
export function calcularPrecoDNA(e: EntradaDNA): ResultadoDNA {
  const values = [
    e.faturamentoReferencia,
    e.custosFixosOperacionais,
    e.variaveis,
    e.impostos,
    e.margem,
    e.embalagem ?? 0,
    e.custoFixoUnidade ?? 0,
  ];
  const cmvValido = Decimal.isDecimal(e.cmvIngredientes)
    ? e.cmvIngredientes.isFinite() && e.cmvIngredientes.gte(0)
    : Number.isFinite(e.cmvIngredientes) && e.cmvIngredientes >= 0;
  if (
    !cmvValido ||
    values.some((v) => !Number.isFinite(v) || v < 0) ||
    [e.variaveis, e.impostos, e.margem].some((v) => v > 1)
  )
    return {
      viavel: false,
      motivo:
        "Informe valores válidos e não negativos. Taxas devem estar entre 0% e 100%.",
    };
  if (e.faturamentoReferencia === 0)
    return {
      viavel: false,
      motivo: "Informe um faturamento de referência maior que zero.",
    };
  const f = new Decimal(e.custosFixosOperacionais).div(e.faturamentoReferencia);
  const denominador = new Decimal(1)
    .minus(f)
    .minus(e.variaveis)
    .minus(e.impostos)
    .minus(e.margem);
  if (denominador.lte(0))
    return { viavel: false, motivo: "O DNA não comporta a margem desejada" };
  const custo = new Decimal(e.cmvIngredientes)
    .plus(e.embalagem ?? 0)
    .plus(e.custoFixoUnidade ?? 0);
  const precoMinimo = custo.div(denominador).ceil();
  if (!precoMinimo.isFinite() || precoMinimo.gt(Number.MAX_SAFE_INTEGER))
    return {
      viavel: false,
      motivo:
        "O preço calculado excede o limite monetário suportado. Revise os valores do DNA.",
    };
  return {
    viavel: true,
    percentualFixos: f.toNumber(),
    cmvMaximoPercentual: denominador.toNumber(),
    markup: new Decimal(1).div(denominador).toNumber(),
    precoMinimo: precoMinimo.toNumber(),
  };
}
const fatoresUnidade = { g: 1, kg: 1000, ml: 1, L: 1000, un: 1 } as const;

export function unidadeUso(origem: Pick<Insumo, "unidade">): "g" | "ml" | "un" {
  if (origem.unidade === "kg" || origem.unidade === "g") return "g";
  if (origem.unidade === "L" || origem.unidade === "ml") return "ml";
  return "un";
}

export function unidadesFicha(origem: Pick<Insumo, "unidade" | "unidadesNaCompra">): Unidade[] {
  const base = unidadeUso(origem);
  if (base === "un") return ["un"];
  const opcoes: Unidade[] = base === "g" ? ["g", "kg"] : ["ml", "L"];
  const total = origem.unidadesNaCompra;
  if (total !== undefined && Number.isSafeInteger(total) && total > 0) opcoes.push("un");
  return opcoes;
}

export function preservarUnidadesDeFicha(
  db: Database,
  origem: Pick<Insumo, "id" | "restaurante_id" | "unidade">,
  novaUnidade: Unidade,
  receita = false,
) {
  const anterior = unidadeUso(origem);
  if (anterior === unidadeUso({ unidade: novaUnidade })) return;
  for (const preparo of [...db.produtos, ...(db.receitas ?? [])]) {
    if (preparo.restaurante_id !== origem.restaurante_id) continue;
    for (const item of preparo.itens) {
      const corresponde = receita
        ? item.receita_id === origem.id
        : !item.receita_id && item.insumo_id === origem.id;
      if (corresponde && item.unidade === undefined) item.unidade = anterior;
    }
  }
}

export function custoUnidadeUso(
  insumo: Insumo,
  unidade: Unidade = unidadeUso(insumo),
): Decimal {
  if (
    !Number.isFinite(insumo.quantidade) ||
    insumo.quantidade <= 0 ||
    !Number.isFinite(insumo.preco) ||
    insumo.preco < 0 ||
    !Number.isFinite(insumo.rendimento) ||
    insumo.rendimento <= 0 ||
    insumo.rendimento > 100
  )
    throw new Error("Insumo com quantidade, preço ou rendimento inválido.");
  if (!unidadesFicha(insumo).includes(unidade)) {
    throw new Error(
      unidade === "un"
        ? "Informe quantas unidades vêm na compra deste insumo."
        : "A unidade da ficha não é compatível com a compra deste insumo.",
    );
  }
  const quantidade =
    unidade === "un" && insumo.unidade !== "un"
      ? new Decimal(insumo.unidadesNaCompra!)
      : new Decimal(insumo.quantidade)
          .times(fatoresUnidade[insumo.unidade])
          .div(fatoresUnidade[unidade]);
  return new Decimal(insumo.preco).div(
    quantidade.times(insumo.rendimento).div(100),
  );
}
export function calcularCMVDecimal(
  produto: Produto,
  insumos: Insumo[],
  receitas: ReceitaCasa[] = [],
  caminho: string[] = [],
): Decimal {
  if (
    !Number.isFinite(produto.rendimento) ||
    produto.rendimento <= 0 ||
    !produto.itens.length
  )
    throw new Error("Inclua ingredientes e um rendimento maior que zero.");
  let total = new Decimal(0);
  for (const item of produto.itens) {
    const insumo = insumos.find(
      (i) =>
        i.id === item.insumo_id && i.restaurante_id === produto.restaurante_id,
    );
    const receita = receitas.find(
      (r) =>
        r.id === item.receita_id && r.restaurante_id === produto.restaurante_id,
    );
    if (item.confirmar)
      throw new Error("Confirme a composição e as quantidades.");
    if (!insumo && !receita)
      throw new Error("Insumo da ficha não encontrado neste restaurante.");
    if (
      !Number.isFinite(item.quantidade) ||
      item.quantidade <= 0 ||
      !Number.isFinite(item.perda) ||
      item.perda < 0 ||
      item.perda >= 100
    )
      throw new Error("Quantidade deve ser positiva e perda menor que 100%.");
    let custo: Decimal;
    if (receita) {
      const unidade = item.unidade ?? unidadeUso(receita);
      if (!unidadesFicha(receita).includes(unidade))
        throw new Error("A unidade da ficha não é compatível com o rendimento desta receita.");
      custo = custoReceita(receita, insumos, receitas, caminho).times(fatoresUnidade[unidade]);
    } else {
      if (insumo!.precoPendente) throw new Error("Preço de insumo pendente.");
      custo = custoUnidadeUso(insumo!, item.unidade);
    }
    total = total.plus(
      custo.times(item.quantidade)
        .div(new Decimal(1).minus(new Decimal(item.perda).div(100))),
    );
  }
  return total.div(produto.rendimento);
}
// Conversão apenas para exibição e consumidores que precisam de number.
export function calcularCMV(
  produto: Produto,
  insumos: Insumo[],
  receitas: ReceitaCasa[] = [],
): number {
  return calcularCMVDecimal(produto, insumos, receitas).toNumber();
}
export function fixosOperacionais(dna: DNA) {
  return dna.fixos
    .filter((f) => f.natureza === "operacional")
    .reduce((s, f) => s + f.valor, 0);
}
export function taxaCanal(canal: Canal) {
  return canal.taxas
    .reduce((s, t) => s.plus(t.percentual), new Decimal(0))
    .div(100)
    .toNumber();
}
export function insumoDeEmbalagem(insumo: Insumo) {
  return insumo.categoria === "embalagem" || /embalagem/i.test(insumo.nome);
}
export function escopoCanal(canal: Pick<Canal, "nome" | "escopo">) {
  return canal.escopo ?? canal.nome;
}
export function escopoPrecoCardapio(produto: Pick<Produto, "precoCardapioCanal">) {
  return produto.precoCardapioCanal ?? "Salão";
}
export function precoCardapioNoCanal(
  produto: Pick<Produto, "precoCardapio" | "precoCardapioCanal">,
  canal: Pick<Canal, "nome" | "escopo">,
) {
  return escopoPrecoCardapio(produto) === escopoCanal(canal) ? produto.precoCardapio : undefined;
}
export function fichaNoCanal(produto: Produto, canal: Pick<Canal, "nome" | "escopo">): Produto {
  const escopo = escopoCanal(canal);
  return { ...produto, itens: produto.itens.filter((item) => !item.canal || item.canal === escopo) };
}
export function entradaPreco(
  dna: DNA,
  canal: Canal,
  produto: Produto,
  insumos: Insumo[],
  receitas: ReceitaCasa[] = [],
): EntradaDNA {
  if (
    dna.restaurante_id !== canal.restaurante_id ||
    dna.restaurante_id !== produto.restaurante_id ||
    dna.competencia !== canal.competencia
  )
    throw new Error(
      "DNA, canal e produto devem pertencer ao mesmo restaurante e competência.",
    );
  const ficha = fichaNoCanal(produto, canal);
  return {
    faturamentoReferencia: dna.faturamento,
    custosFixosOperacionais: fixosOperacionais(dna),
    variaveis: taxaCanal(canal),
    impostos: dna.imposto / 100,
    margem: dna.margem / 100,
    cmvIngredientes: calcularCMVDecimal(ficha, insumos, receitas),
    embalagem: ficha.itens.some(
      (item) =>
        insumos.some(
          (i) =>
            i.id === item.insumo_id &&
            insumoDeEmbalagem(i),
        ),
    )
      ? 0
      : (canal.embalagem ?? produto.embalagem),
    custoFixoUnidade: canal.custoUnidade,
  };
}
export function calcularContribuicao(e: EntradaDNA, preco: number) {
  if (!Number.isFinite(preco) || preco <= 0) return null;
  const p = new Decimal(preco);
  const custo = new Decimal(e.cmvIngredientes)
    .plus(e.embalagem ?? 0)
    .plus(e.custoFixoUnidade ?? 0);
  return p
    .minus(custo)
    .minus(p.times(new Decimal(e.variaveis).plus(e.impostos)));
}
export function calcularMargens(e: EntradaDNA, preco: number) {
  if (e.faturamentoReferencia <= 0) return null;
  const contribuicao = calcularContribuicao(e, preco);
  if (!contribuicao) return null;
  const contribuicaoPercentual = contribuicao.div(preco);
  return {
    margem: contribuicaoPercentual
      .minus(
        new Decimal(e.custosFixosOperacionais).div(e.faturamentoReferencia),
      )
      .toNumber(),
    contribuicao: contribuicao.toNumber(),
    contribuicaoPercentual: contribuicaoPercentual.toNumber(),
  };
}
export function dnaDaCompetencia(
  dnas: DNA[],
  restauranteId: string,
  competencia: string,
) {
  return dnas.find(
    (d) => d.restaurante_id === restauranteId && d.competencia === competencia,
  );
}
export const dinheiro = (centavos: number | Decimal) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    new Decimal(centavos).div(100).toNumber(),
  );
export const percentual = (valor: number) =>
  new Intl.NumberFormat("pt-BR", {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(valor);
export function paraCentavos(valor: string | number) {
  const d = new Decimal(
    typeof valor === "string" ? numeroBR(valor) : valor || 0,
  )
    .times(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  if (!d.isFinite() || d.lt(0) || d.gt(Number.MAX_SAFE_INTEGER))
    throw new Error("Valor monetário inválido.");
  return d.toNumber();
}

export function numeroBR(valor: string): number {
  const v = valor.trim();
  if (!v) return 0;
  if (
    !/^-?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/.test(v) &&
    !/^-?\d+(?:\.\d+)?$/.test(v)
  )
    throw new Error("Use um número válido, como 1.234,56.");
  return Number(v.includes(",") ? v.replaceAll(".", "").replace(",", ".") : v);
}
export function custoReceita(
  r: ReceitaCasa,
  insumos: Insumo[],
  receitas: ReceitaCasa[],
  caminho: string[] = [],
): Decimal {
  if (caminho.includes(r.id))
    throw new Error("Referência circular em receita da casa.");
  if (r.pendente || r.perda < 0 || r.perda >= 100 || r.rendimento <= 0)
    throw new Error("Receita da casa pendente.");
  return calcularCMVDecimal(
    { ...r, embalagem: 0, rendimento: 1 },
    insumos,
    receitas,
    [...caminho, r.id],
  )
    .div(r.rendimento * fatoresUnidade[r.unidade])
    .div(new Decimal(1).minus(new Decimal(r.perda).div(100)));
}
