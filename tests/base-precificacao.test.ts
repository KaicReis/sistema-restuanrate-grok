import { expect, it } from "vitest";
import {
  baseAnualPrecificacao, baseEfetivaPrecificacao, basePrecificacaoSchema, competenciasEncerradasBaseAnual, dnaParaPrecificacao,
} from "../src/lib/base-precificacao";
import { calcularContribuicao, calcularMargens, calcularPrecoDNA, entradaPreco } from "../src/lib/dna";
import { fixosOperacionaisVigentes } from "../src/lib/fixos";
import { demonstrativo } from "../src/lib/financeiro";
import { mesclarDados } from "../src/lib/import-data";
import { validarBackup } from "../src/lib/storage";
import { criarBase, novoDNA, novosCanais } from "../src/lib/storage/seed";
import { dnaComRateio, rateioAluguel } from "../src/lib/v2";
import type { Insumo, Produto } from "../src/lib/types";

const zero = { pedidos: 0, subtotal: 0, frete: 0, total: 0 };
const real = (competencia: string, subtotal: number, periodoAte?: string) => ({
  competencia, periodoAte, pedidosExportados: 1, salaoDesde: `${competencia}-01`,
  canais: { salao: { pedidos: 1, subtotal, frete: 0, total: subtotal }, retirada: zero, delivery: zero },
});
const fechamento = (competencia: string, receitaBruta: number, restaurante_id = "bar") => ({
  competencia, restaurante_id, receitaBruta, descontos: 0, estornos: 0,
});
const estimado = (competencia: string, valor: number, restaurante_id = "bora") => ({
  competencia, unidadesNoArquivo: 10, setores: [{ restaurante_id, unidades: 10, valor }],
});

it("calcula a média dos realizados do setor em 12 meses sem completar meses ausentes", () => {
  const db = criarBase();
  db.fechamentosFinanceiros = [
    { ...fechamento("2026-01", 12_000), descontos: 1_000, estornos: 1_000 },
    { ...fechamento("2026-02", 99_000), estornos: undefined },
    fechamento("2026-04", 10_000), fechamento("2026-03", 80_000, "bora"),
    fechamento("2025-05", 60_000), fechamento("2026-06", 99_000), fechamento("2026-07", 98_000),
  ];
  db.dnas = [{ ...novoDNA("bar", "2026-02"), faturamento: 8_000, tipoFaturamento: "realizado" }];
  db.vendasAnotai = [real("2026-03", 9_000, "2026-03-20"), real("2026-04", 7_000), real("2026-05", 6_000)];
  db.vendasSetorCanal = db.vendasAnotai.map(({ competencia, periodoAte, canais }) => ({
    competencia, periodoAte, desatualizada: competencia === "2026-05",
    linhas: [{ restaurante_id: "bar", canal: "salao", subtotal: canais.salao.subtotal }],
  }));
  db.vendasSetoresEstimadas = [
    estimado("2026-01", 55_000, "bar"), estimado("2026-02", 55_000, "bar"), estimado("2026-04", 55_000, "bar"),
  ];

  expect(baseAnualPrecificacao(db, "bar", "2026-06", "2026-08")).toEqual({
    inicio: "2025-06", fim: "2026-05", valor: 8333,
    meses: [
      { competencia: "2026-01", valor: 10000, fonte: "dre" },
      { competencia: "2026-02", valor: 8000, fonte: "dna" },
      { competencia: "2026-04", valor: 7000, fonte: "anotai" },
    ],
  });
});

it("limita a consulta aos meses anteriores à competência e ao mês corrente local", () => {
  const db = criarBase();
  db.fechamentosFinanceiros = [
    fechamento("2025-01", 11_000), fechamento("2026-01", 20_000),
    fechamento("2026-02", 30_000), fechamento("2026-03", 40_000),
  ];
  const encerradas = competenciasEncerradasBaseAnual("2026-08", "2026-03");
  expect(encerradas).toHaveLength(12);
  expect(encerradas[0]).toBe("2025-03");
  expect(encerradas.at(-1)).toBe("2026-02");
  expect(competenciasEncerradasBaseAnual("2026-02", "2026-08").at(-1)).toBe("2026-01");
  expect(competenciasEncerradasBaseAnual("2026-13", "2026-08")).toEqual([]);
  expect(baseAnualPrecificacao(db, "bar", "2026-08", "2026-03")?.valor).toBe(25_000);
  expect(baseAnualPrecificacao(db, "bar", "2026-02", "2026-08")?.valor).toBe(20_000);
  expect(baseAnualPrecificacao(db, "bar", "2025-02", "2026-08")?.valor).toBe(11_000);
  expect(baseAnualPrecificacao(db, "bar", "2027-06", "2026-03")?.valor).toBe(25_000);
});

it("preserva dezembro e os demais meses do ano anterior ao entrar em janeiro", () => {
  const db = criarBase();
  db.fechamentosFinanceiros = [
    fechamento("2024-12", 98_000), fechamento("2025-01", 30_000),
    fechamento("2025-12", 50_000), fechamento("2026-01", 99_000),
  ];

  expect(baseAnualPrecificacao(db, "bar", "2026-01", "2026-01")).toEqual({
    inicio: "2025-01", fim: "2025-12", valor: 40_000,
    meses: [
      { competencia: "2025-01", valor: 30_000, fonte: "dre" },
      { competencia: "2025-12", valor: 50_000, fonte: "dre" },
    ],
  });
});

it("calcula a média pelas estimativas parciais do Bora com relatório até o fim do mês", () => {
  const db = criarBase();
  db.basesPrecificacao = [{ restaurante_id: "bora", modo: "manual", valor: 900_000 }];
  db.vendasAnotai = [real("2026-10", 999_999), real("2026-11", 999_999, "2026-11-30")];
  db.vendasSetoresEstimadas = [
    estimado("2026-07", 999_999, "bar"),
    { ...estimado("2026-08", 999_999), periodoAte: "2026-08-30", relatorioParcial: true },
    estimado("2026-09", 323_100),
    { ...estimado("2026-10", 501_800), unidadesNoArquivo: 12, itensPendentes: [
      { item: "Produto sem vínculo", unidades: 2, motivo: "produto" },
    ] },
    { ...estimado("2026-11", 840_600), periodoAte: "2026-11-30", relatorioParcial: true },
    estimado("2026-12", 999_999),
  ];

  expect(baseEfetivaPrecificacao(db, "bora", "2026-12", "2026-12")).toEqual({
    modo: "automatica", inicio: "2025-12", fim: "2026-11", valor: 555_167,
    meses: [
      { competencia: "2026-09", valor: 323_100, fonte: "estimativa_parcial" },
      { competencia: "2026-10", valor: 501_800, fonte: "estimativa_parcial" },
      { competencia: "2026-11", valor: 840_600, fonte: "estimativa_parcial" },
    ],
  });
  expect(dnaParaPrecificacao(db, novoDNA("bora", "2026-12"), "2026-12").faturamento).toBe(555_167);
});

it("usa estimativa completa quando há cobertura e não converte setor ausente na matriz em zero", () => {
  const db = criarBase();
  db.vendasAnotai = [real("2026-08", 25_000), real("2026-09", 30_000), real("2026-10", 35_000)];
  db.vendasSetorCanal = [
    { competencia: "2026-08", linhas: [{ restaurante_id: "bar", canal: "salao", subtotal: 25_000 }] },
    { competencia: "2026-09", linhas: [
      { restaurante_id: "bora", canal: "salao", subtotal: 0 },
      { restaurante_id: "bar", canal: "salao", subtotal: 30_000 },
    ] },
  ];
  db.vendasSetoresEstimadas = [
    { ...estimado("2026-08", 24_000), unidadesNoArquivo: 12, unidadesExcluidas: 2 },
    estimado("2026-09", 28_000),
    { ...estimado("2026-10", 30_000), unidadesNoArquivo: 12 },
  ];

  expect(baseAnualPrecificacao(db, "bora", "2026-11", "2026-12")).toMatchObject({
    valor: 18_000,
    meses: [
      { competencia: "2026-08", valor: 24_000, fonte: "estimativa" },
      { competencia: "2026-09", valor: 0, fonte: "anotai" },
      { competencia: "2026-10", valor: 30_000, fonte: "estimativa_parcial" },
    ],
  });
});

it("não usa totais da Vila, metas ou demonstrativos de exemplo", () => {
  const db = criarBase();
  db.dnas = [
    { ...novoDNA("bar", "2026-01"), faturamento: 8000 },
    { ...novoDNA("bar", "2026-02"), faturamento: 9000, tipoFaturamento: "realizado", historico: true },
    { ...novoDNA("bar", "2026-03"), faturamento: -50, tipoFaturamento: "realizado" },
  ];
  db.fechamentosFinanceiros = [
    { ...fechamento("2026-03", 1000), descontos: 2000 },
    fechamento("2026-01", 99_000, "a-vila"),
  ];
  db.vendasAnotai = [real("2026-01", 70_000)];
  db.faturamentosConsolidados = [{ competencia: "2026-01", valor: 70_000, fonte: "anotai", coberturaSalao: "integral" }];
  db.vendasSetoresEstimadas = [{
    competencia: "2026-02", unidadesNoArquivo: 5, setores: [{ restaurante_id: "bora", unidades: 5, valor: 50_000 }],
  }];

  expect(baseAnualPrecificacao(db, "bar", "2026-04", "2026-05")).toBeNull();
  expect(baseAnualPrecificacao(db, "a-vila", "2026-04", "2026-05")).toBeNull();
  expect(dnaParaPrecificacao(db, { ...novoDNA("bar", "2026-04"), faturamento: 100_000 }, "2026-05").faturamento).toBe(0);
});

it("inclui zero apurado, atualiza a média e mantém os registros antigos de base legíveis", () => {
  const db = criarBase();
  db.fechamentosFinanceiros = [fechamento("2026-01", 0), fechamento("2026-02", 30_000)];
  const legado = basePrecificacaoSchema.parse({
    modo: "media", restaurante_id: "bar", valor: 10_000, ano: 2026, menorMes: "2026-01",
    meses: [
      { competencia: "2026-01", valor: 0, fonte: "dre" },
      { competencia: "2026-02", valor: 30_000, fonte: "estimativa" },
      { competencia: "2026-03", valor: 0, fonte: "substituido" },
    ],
  });
  db.basesPrecificacao = [legado, { restaurante_id: "bora", modo: "manual", valor: 20_000 }];
  const restaurado = validarBackup(JSON.parse(JSON.stringify(mesclarDados(db, criarBase()))));
  const dna = novoDNA("bar", "2026-04");

  expect(restaurado.basesPrecificacao).toEqual(db.basesPrecificacao);
  expect(dnaParaPrecificacao(restaurado, dna, "2026-05").faturamento).toBe(15_000);
  expect(dnaParaPrecificacao(restaurado, novoDNA("bora", "2026-04"), "2026-05").faturamento).toBe(20_000);
  expect(baseEfetivaPrecificacao(restaurado, "bar", "2027-08", "2027-08")).toEqual(legado);
  expect(baseEfetivaPrecificacao(restaurado, "bar", "2026-02", "2026-05")).toMatchObject({
    modo: "automatica", valor: 0,
  });
  restaurado.fechamentosFinanceiros![1].receitaBruta = 50_000;
  expect(dnaParaPrecificacao(restaurado, dna, "2026-05").faturamento).toBe(25_000);
  expect(basePrecificacaoSchema.safeParse({ ...legado, valor: 550 }).success).toBe(false);
});

it("troca apenas o denominador da precificação sem alterar a ficha, o DRE ou o rateio", () => {
  const db = criarBase();
  const mes = "2026-02";
  db.dnas = [{ ...novoDNA("bar", mes), faturamento: 10_000, tipoFaturamento: "realizado", fixos: [
    { id: "despesa", categoria: "Operação", descricao: "Despesa", valor: 900, natureza: "operacional" },
  ] }];
  db.alugueis = [{ competencia: mes, valor: 1000, regra: "fixo", percentuais: { bar: 100 } }];
  db.fechamentosFinanceiros = [fechamento("2026-01", 20_000), fechamento(mes, 10_000)];
  const canal = novosCanais("bar", mes)[0];
  const insumo: Insumo = { id: "i", restaurante_id: "bar", nome: "Item", unidade: "g", quantidade: 1000, preco: 1500, rendimento: 100 };
  const produto: Produto = { id: "p", restaurante_id: "bar", nome: "Produto", rendimento: 1, itens: [{ insumo_id: "i", quantidade: 100, perda: 0 }], embalagem: 0 };
  const dre = demonstrativo(db, mes, "bar");
  const rateio = rateioAluguel(db, mes);
  const dna = dnaComRateio(db, "bar", mes);
  const antes = entradaPreco(dna, canal, produto, [insumo]);
  const depois = entradaPreco(dnaParaPrecificacao(db, dna, "2026-03"), canal, produto, [insumo]);

  expect(depois).toEqual({ ...antes, faturamentoReferencia: 20_000 });
  expect(calcularPrecoDNA(depois)).not.toEqual(calcularPrecoDNA(antes));
  expect(demonstrativo(db, mes, "bar")).toEqual(dre);
  expect(rateioAluguel(db, mes)).toEqual(rateio);
  expect(db.dnas[0].faturamento).toBe(10_000);
});

it("aplica fixos recorrentes, aluguel, imposto e taxas à precificação no mês seguinte", () => {
  const db = criarBase();
  const restaurante = "bora";
  const anterior = "2026-11";
  const mes = "2026-12";
  const proLabore = { id: "fixo", categoria: "Pessoal", descricao: "Pró-labore", valor: 400_000, natureza: "operacional" as const };
  const amortizacao = { ...proLabore, id: "divida", descricao: "Dívida", natureza: "amortizacao" as const };
  db.dnas = [
    { ...novoDNA(restaurante, anterior), fixos: [proLabore, amortizacao] },
    novoDNA(restaurante, mes),
    { ...novoDNA(restaurante, "2027-01"), fixos: [{ ...proLabore, valor: 450_000 }] },
  ];
  db.alugueis = [{ competencia: anterior, valor: 175_000, regra: "fixo", percentuais: { bora: 100 } }];
  db.fechamentosFinanceiros = [fechamento(anterior, 2_500_000, restaurante)];
  const canal = { ...novosCanais(restaurante, mes)[3], taxas: [{ id: "taxa", descricao: "Plataforma", percentual: 26.5 }] };
  const insumo: Insumo = { id: "i", restaurante_id: restaurante, nome: "Item", unidade: "un", quantidade: 1, preco: 1228, rendimento: 100 };
  const produto: Produto = { id: "p", restaurante_id: restaurante, nome: "Produto", rendimento: 1, itens: [{ insumo_id: "i", quantidade: 1, perda: 0 }], embalagem: 0 };
  const dna = dnaComRateio(db, restaurante, mes);
  const entrada = entradaPreco(dnaParaPrecificacao(db, dna, mes), canal, produto, [insumo]);

  expect(dna.fixos.map(({ id }) => id)).toEqual(["fixo", "rateio-aluguel"]);
  expect(entrada.custosFixosOperacionais).toBe(575_000);
  expect(calcularPrecoDNA(entrada)).toMatchObject({ viavel: true, percentualFixos: 0.23, precoMinimo: 11696 });
  expect(calcularMargens(entrada, 3600)?.margem).toBeCloseTo(0.063889);
  expect(calcularContribuicao({ ...entrada, faturamentoReferencia: 0 }, 3600)?.toNumber()).toBe(1058);
  expect(db.dnas[1].fixos).toEqual([]);

  db.dnas[1].fixosConfigurados = true;
  expect(fixosOperacionaisVigentes(db, restaurante, mes)).toEqual({ competencia: mes, fixos: [] });
  expect(dnaComRateio(db, restaurante, mes).fixos.map(({ id }) => id)).toEqual(["rateio-aluguel"]);
  expect(dnaComRateio(db, restaurante, anterior).fixos.map(({ id }) => id)).toEqual(["fixo", "divida", "rateio-aluguel"]);
});
