import { describe, expect, it } from "vitest";
import { baseEquilibrio, calcularEquilibrio, demonstrativo, ultimaReceitaDisponivelDre } from "../src/lib/financeiro";
import { novoDNA } from "../src/lib/storage/seed";
import { consolidar } from "../src/lib/v2";
import type { Database } from "../src/lib/types";

const mes = "2026-11";
function base(): Database {
  return {
    version: 2,
    restaurantes: [
      { id: "a-vila", nome: "A Vila", regime: "Simples" },
      { id: "bora", nome: "Bora", regime: "Simples" },
      { id: "nativos", nome: "Nativos", regime: "Simples" },
    ],
    dnas: [
      { ...novoDNA("bora", mes), faturamento: 1_000_000, cmvReal: 300_000, variaveisReais: 100_000 },
      { ...novoDNA("nativos", mes), faturamento: 500_000, cmvReal: 100_000, variaveisReais: 50_000 },
    ],
    fechamentosFinanceiros: [
      { restaurante_id: "bora", competencia: mes, receitaBruta: 1_050_000, descontos: 20_000, estornos: 30_000, impostos: 100_000, fixos: 175_000 },
      { restaurante_id: "nativos", competencia: mes, receitaBruta: 500_000, descontos: 0, estornos: 0, impostos: 50_000, fixos: 75_000 },
    ],
    alugueis: [{ competencia: mes, valor: 75_000, regra: "faturamento", percentuais: {} }],
    canais: [],
    insumos: [],
    produtos: [],
    precos: [],
  };
}

function comAnotai() {
  const db = base();
  db.vendasAnotai = [{
    competencia: mes, salaoDesde: "2026-11-01", pedidosExportados: 10,
    canais: {
      salao: { pedidos: 6, subtotal: 900_000, frete: 0, total: 900_000 },
      delivery: { pedidos: 3, subtotal: 400_000, frete: 1000, total: 401_000 },
      retirada: { pedidos: 1, subtotal: 100_000, frete: 0, total: 100_000 },
    },
  }];
  db.vendasSetorCanal = [{
    competencia: mes, linhas: [
      { restaurante_id: "bora", canal: "salao", subtotal: 800_000, pedidos: 5 },
      { restaurante_id: "bora", canal: "delivery", subtotal: 300_000, pedidos: 2 },
      { restaurante_id: "bora", canal: "retirada", subtotal: 100_000, pedidos: 1 },
      { restaurante_id: "nativos", canal: "salao", subtotal: 100_000, pedidos: 1 },
      { restaurante_id: "nativos", canal: "delivery", subtotal: 100_000, pedidos: 1 },
    ],
  }];
  db.vendasSetoresEstimadas = [{
    competencia: mes, unidadesNoArquivo: 220, relatorioParcial: true, periodoAte: "2026-11-30",
    setores: [{ restaurante_id: "bora", unidades: 220, valor: 840_600 }],
  }];
  return db;
}

describe("Financeiro", () => {
  it("consolida a receita depois dos abatimentos e conta o aluguel uma vez", () => {
    const db = base();
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: 1_000_000, contribuicao: 500_000, fixos: 175_000,
      aluguel: 50_000, resultado: 275_000, margem: 0.275,
    });
    expect(demonstrativo(db, mes, "a-vila")).toMatchObject({
      receita: 1_500_000, fixos: 250_000, aluguel: 75_000, resultado: 475_000,
    });
  });

  it("mantém dados faltantes pendentes sem substituir o realizado pela alíquota do DNA", () => {
    const db = base();
    db.fechamentosFinanceiros![0].impostos = undefined;
    expect(demonstrativo(db, mes, "a-vila")).toMatchObject({
      impostos: null, contribuicao: null, resultado: null,
    });
    expect(baseEquilibrio(db, mes, "bora")).toMatchObject({
      receitaReal: 1_000_000, fonteFixos: "realizado", fonteAliquotas: "dna",
      aliquotas: { cmv: 0.3, variaveis: 0.1, impostos: 0.1 },
    });
  });

  it("rateia pelo DRE realizado mesmo se a meta no DNA for zero", () => {
    const db = base();
    db.dnas.forEach((dna) => { dna.faturamento = 0; });
    expect(demonstrativo(db, mes, "bora")).toMatchObject({ aluguel: 50_000, resultado: 275_000 });
    expect(demonstrativo(db, mes, "a-vila").resultado).toBe(475_000);
  });

  it("rateia R$ 7.000 em quatro parcelas de R$ 1.750, sem aluguel de Vinhos", () => {
    const db = base();
    db.restaurantes.push(
      { id: "bar", nome: "Bar", regime: "Simples" },
      { id: "marias", nome: "Maria’s", regime: "Simples" },
      { id: "vinhos", nome: "Carta de Vinhos", regime: "Simples" },
    );
    db.fechamentosFinanceiros = [];
    db.alugueis = [{
      competencia: mes, valor: 700_000, regra: "fixo",
      percentuais: { nativos: 25, bora: 25, bar: 25, marias: 25 },
    }];
    for (const id of ["nativos", "bora", "bar", "marias"]) {
      expect(demonstrativo(db, mes, id)).toMatchObject({ aluguel: 175_000, aluguelProvisorio: false });
    }
    expect(demonstrativo(db, mes, "vinhos").aluguel).toBe(0);
    expect(demonstrativo(db, mes, "a-vila").aluguel).toBe(700_000);
  });

  it("usa o mesmo resultado e margem no DRE e na visão da Vila", () => {
    const db = base();
    const dre = demonstrativo(db, mes, "a-vila");
    expect(consolidar(db, mes)).toMatchObject({
      receita: dre.receita, cmv: dre.cmv, lucro: dre.resultado, margem: dre.margem,
    });
  });

  it("mostra a estimativa do setor e reaproveita os fixos recorrentes sem fechar o resultado", () => {
    const db = base();
    delete db.dnas[0].cmvReal;
    delete db.dnas[0].variaveisReais;
    db.dnas.push({
      ...novoDNA("bora", "2026-10"),
      fixosConfigurados: true,
      fixos: [
        { id: "equipe", categoria: "Pessoal", descricao: "Equipe", natureza: "operacional", valor: 434_655 },
        { id: "rateio-aluguel", categoria: "Aluguel", descricao: "Aluguel", natureza: "operacional", valor: 175_000 },
      ],
    });
    db.fechamentosFinanceiros![0] = { restaurante_id: "bora", competencia: mes, descontos: 0, estornos: 0 };
    db.vendasSetoresEstimadas = [{
      competencia: mes, unidadesNoArquivo: 500, relatorioParcial: true, periodoAte: "2026-11-30",
      setores: [{ restaurante_id: "bora", unidades: 220, valor: 840_600 }],
    }];
    db.alugueis = [{ competencia: mes, valor: 350_000, regra: "fixo", percentuais: { nativos: 50, bora: 50 } }];

    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: null,
      receitaEstimada: { valor: 840_600, unidades: 220, periodoAte: "2026-11-30" },
      descontos: 0, estornos: 0, fixos: 434_655, fonteFixos: "dna", aluguel: 175_000,
      cmv: null, resultado: null,
    });
    expect(baseEquilibrio(db, mes, "bora")).toMatchObject({ receitaReal: null, fixos: 609_655, fonteFixos: "dna" });
    expect(demonstrativo(db, "2026-12", "bora").receitaEstimada).toBeNull();
    expect(demonstrativo(db, mes, "a-vila").receitaEstimada).toBeNull();

    Object.assign(db.fechamentosFinanceiros![0], { receitaBruta: 900_000, impostos: 25_000 });
    Object.assign(db.dnas[0], { cmvReal: 200_000, variaveisReais: 20_000 });
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: 900_000, receitaEstimada: null, fixos: 434_655, fonteFixos: "dna", resultado: 45_345,
    });

    db.fechamentosFinanceiros![0].fixos = 0;
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: 900_000, receitaEstimada: null, fixos: 0, fonteFixos: "realizado", resultado: 480_000,
    });
  });

  it("usa os abatimentos confirmados e a alíquota do DNA na estimativa, preservando o resultado realizado", () => {
    const db = base();
    db.fechamentosFinanceiros![0] = { restaurante_id: "bora", competencia: mes, descontos: 0, estornos: 0 };
    db.vendasSetoresEstimadas = [{
      competencia: mes, unidadesNoArquivo: 220, relatorioParcial: true, periodoAte: "2026-11-30",
      setores: [{ restaurante_id: "bora", unidades: 220, valor: 840_600 }],
    }];
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: null, receitaEstimada: { valor: 840_600, aposAbatimentos: 840_600 },
      aliquotaReferencia: 10, impostosEstimados: 84_060, impostos: null, resultado: null,
    });

    db.fechamentosFinanceiros![0].descontos = 20_000;
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receitaEstimada: { valor: 840_600, aposAbatimentos: 820_600 }, impostosEstimados: 82_060,
    });

    delete db.fechamentosFinanceiros![0].estornos;
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receitaEstimada: { valor: 840_600, aposAbatimentos: null }, impostosEstimados: null,
    });

    Object.assign(db.fechamentosFinanceiros![0], { receitaBruta: 900_000, estornos: 0, impostos: 0 });
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receitaEstimada: null, receita: 880_000, impostos: 0, impostosEstimados: null,
    });
  });

  it("encontra a receita anterior da operação para consulta sem lançar valores no mês selecionado", () => {
    const db = base();
    db.fechamentosFinanceiros![0] = { restaurante_id: "bora", competencia: mes, descontos: 0, estornos: 0 };
    db.vendasSetoresEstimadas = [{
      competencia: mes, unidadesNoArquivo: 220, setores: [{ restaurante_id: "bora", unidades: 220, valor: 840_600 }],
    }];
    db.dnas.push(novoDNA("bora", "2026-12"));
    expect(ultimaReceitaDisponivelDre(db, "2026-12", "bora")).toEqual({
      competencia: mes, valor: 840_600, fonte: "estimada",
    });
    expect(ultimaReceitaDisponivelDre(db, mes, "bora")).toBeNull();
    expect(demonstrativo(db, "2026-12", "bora")).toMatchObject({
      receita: null, receitaEstimada: null, descontos: null, estornos: null, impostosEstimados: null,
    });
  });

  it("usa a receita consolidada sem repetir abatimentos quando o DRE setorial está incompleto", () => {
    const db = base();
    db.faturamentosConsolidados = [{
      competencia: mes, valor: 1_600_000, fonte: "anotai", coberturaSalao: "integral",
    }];
    expect(demonstrativo(db, mes, "a-vila")).toMatchObject({ receita: 1_500_000, fonteReceita: "dre" });
    delete db.fechamentosFinanceiros![1].receitaBruta;
    expect(demonstrativo(db, mes, "a-vila")).toMatchObject({
      receita: 1_600_000, fonteReceita: "anotai", descontos: 20_000, estornos: 30_000,
      resultado: 575_000,
    });
    expect(demonstrativo(db, mes, "nativos").receita).toBeNull();
    db.faturamentosConsolidados[0].coberturaSalao = "ausente";
    expect(demonstrativo(db, mes, "a-vila")).toMatchObject({
      receita: 1_600_000, receitaParcial: true, resultado: null, margem: null,
    });
    db.faturamentosConsolidados[0].coberturaSalao = "integral";
    db.faturamentosConsolidados[0].periodoAte = "2026-11-21";
    expect(demonstrativo(db, mes, "a-vila")).toMatchObject({
      receita: 1_600_000, receitaParcial: true, resultado: null, margem: null,
    });
    expect(baseEquilibrio(db, mes, "a-vila").receitaReal).toBeNull();
  });

  it("usa o detalhamento do setor no DRE e ponto de equilíbrio quando a receita manual está incompleta", () => {
    const db = comAnotai();
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: 1_000_000, fonteReceita: "dre", receitaAnotai: null, receitaEstimada: null,
    });
    delete db.fechamentosFinanceiros![0].receitaBruta;
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: 1_200_000, fonteReceita: "anotai", receitaEstimada: null, receitaParcial: false,
      receitaAnotai: { valor: 1_200_000, coberturaSalao: "integral" },
      descontos: 20_000, estornos: 30_000, contribuicao: 700_000,
    });
    expect(baseEquilibrio(db, mes, "bora")).toMatchObject({
      receitaReal: 1_200_000, fonteAliquotas: "realizado", aliquotas: { cmv: 0.25 },
    });
  });

  it.each(["ausente", "desatualizada", "sem venda de referência", "sem linha do setor"])(
    "preserva a estimativa quando a matriz está %s",
    (caso) => {
      const db = comAnotai();
      delete db.fechamentosFinanceiros![0].receitaBruta;
      if (caso === "ausente") delete db.vendasSetorCanal;
      if (caso === "desatualizada") db.vendasSetorCanal![0].desatualizada = true;
      if (caso === "sem venda de referência") delete db.vendasAnotai;
      if (caso === "sem linha do setor") {
        const linhas = db.vendasSetorCanal![0].linhas.filter(
          (linha) => linha.restaurante_id === "nativos",
        );
        db.vendasSetorCanal![0].linhas = linhas;
        for (const canal of ["salao", "delivery", "retirada"] as const) {
          const detalhe = linhas.find((linha) => linha.canal === canal);
          const subtotal = detalhe?.subtotal ?? 0;
          db.vendasAnotai![0].canais[canal] = { pedidos: detalhe?.pedidos ?? 0, subtotal, frete: 0, total: subtotal };
        }
      }
      expect(demonstrativo(db, mes, "bora")).toMatchObject({
        receita: null, receitaAnotai: null, resultado: null,
        receitaEstimada: { valor: 840_600, unidades: 220 },
      });
      expect(baseEquilibrio(db, mes, "bora").receitaReal).toBeNull();
    },
  );

  it("exibe a receita do Anotaí sem apurar resultado quando existe data de corte ou cobertura incompleta", () => {
    const db = comAnotai();
    delete db.fechamentosFinanceiros![0].receitaBruta;
    db.vendasAnotai![0].periodoAte = "2026-11-30";
    db.vendasSetorCanal![0].periodoAte = "2026-11-30";
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: 1_200_000, receitaParcial: true, receitaEstimada: null, contribuicao: null, resultado: null,
      receitaAnotai: { coberturaSalao: "integral", periodoAte: "2026-11-30" },
    });
    expect(baseEquilibrio(db, mes, "bora")).toMatchObject({
      receitaReal: null, aliquotas: { cmv: null, variaveis: null },
    });

    delete db.vendasAnotai![0].periodoAte;
    delete db.vendasSetorCanal![0].periodoAte;
    db.vendasAnotai![0].salaoDesde = "2026-11-15";
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: 1_200_000, receitaParcial: true, resultado: null,
      receitaAnotai: { coberturaSalao: "parcial" },
    });
    expect(baseEquilibrio(db, mes, "bora").receitaReal).toBeNull();
  });

  it("preserva os outros canais como parciais quando não há cobertura do salão", () => {
    const db = comAnotai();
    delete db.fechamentosFinanceiros![0].receitaBruta;
    delete db.vendasAnotai![0].salaoDesde;
    db.vendasAnotai![0].canais.salao = { pedidos: 0, subtotal: 0, frete: 0, total: 0 };
    db.vendasSetorCanal![0].linhas = db.vendasSetorCanal![0].linhas.filter(({ canal }) => canal !== "salao");
    expect(demonstrativo(db, mes, "bora")).toMatchObject({
      receita: 400_000, receitaParcial: true, resultado: null,
      receitaAnotai: { coberturaSalao: "ausente" },
    });
    expect(baseEquilibrio(db, mes, "bora").receitaReal).toBeNull();
  });

  it("calcula a meta em centavos e não divide por zero dias nem margem não positiva", () => {
    expect(calcularEquilibrio(225_000, 0.5, 300_000, 11)).toEqual({
      ponto: 450_000, falta: 150_000, porDia: 13_637,
    });
    expect(calcularEquilibrio(300_000, 0.7 - 0.2, 700_000, 0)).toEqual({
      ponto: 600_000, falta: 0, porDia: null,
    });
    expect(calcularEquilibrio(300_000, 0, 700_000, 12)).toEqual({
      ponto: null, falta: null, porDia: null,
    });
  });
});
