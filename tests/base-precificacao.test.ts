import { expect, it } from "vitest";
import {
  baseAnualRealizada, basePrecificacaoSchema, competenciasEncerradasBaseAnual, dnaParaPrecificacao,
} from "../src/lib/base-precificacao";
import { calcularPrecoDNA, entradaPreco } from "../src/lib/dna";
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

  expect(baseAnualRealizada(db, "bar", "2026-06", "2026-08")).toEqual({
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
  expect(baseAnualRealizada(db, "bar", "2026-08", "2026-03")?.valor).toBe(25_000);
  expect(baseAnualRealizada(db, "bar", "2026-02", "2026-08")?.valor).toBe(20_000);
  expect(baseAnualRealizada(db, "bar", "2025-02", "2026-08")?.valor).toBe(11_000);
  expect(baseAnualRealizada(db, "bar", "2027-06", "2026-03")?.valor).toBe(25_000);
});

it("preserva dezembro e os demais meses do ano anterior ao entrar em janeiro", () => {
  const db = criarBase();
  db.fechamentosFinanceiros = [
    fechamento("2024-12", 98_000), fechamento("2025-01", 30_000),
    fechamento("2025-12", 50_000), fechamento("2026-01", 99_000),
  ];

  expect(baseAnualRealizada(db, "bar", "2026-01", "2026-01")).toEqual({
    inicio: "2025-01", fim: "2025-12", valor: 40_000,
    meses: [
      { competencia: "2025-01", valor: 30_000, fonte: "dre" },
      { competencia: "2025-12", valor: 50_000, fonte: "dre" },
    ],
  });
});

it("não usa totais da Vila, metas, estimativas ou demonstrativos de exemplo", () => {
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
    competencia: "2026-02", unidadesNoArquivo: 5, setores: [{ restaurante_id: "bar", unidades: 5, valor: 50_000 }],
  }];

  expect(baseAnualRealizada(db, "bar", "2026-04", "2026-05")).toBeNull();
  expect(baseAnualRealizada(db, "a-vila", "2026-04", "2026-05")).toBeNull();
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
  expect(dnaParaPrecificacao(restaurado, novoDNA("bora", "2026-04"), "2026-05").faturamento).toBe(0);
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
