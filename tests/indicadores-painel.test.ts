import { afterEach, describe, expect, it, vi } from "vitest";
import { indicadoresPainel } from "../src/lib/indicadores-painel";
import { novoDNA } from "../src/lib/storage/seed";
import type { Database } from "../src/lib/types";

const nov = "2026-11";
const dez = "2026-12";
const totais = (pedidos: number, subtotal: number, frete = 0) => ({ pedidos, subtotal, frete, total: subtotal + frete });

function base(): Database {
  return {
    version: 2,
    restaurantes: [
      { id: "a-vila", nome: "A Vila", regime: "Simples", grupo: true },
      { id: "bora", nome: "Bora", regime: "Simples" },
      { id: "bar", nome: "Bar", regime: "Simples" },
    ],
    dnas: [], canais: [], insumos: [], precos: [], produtos: [],
  };
}

function painel(db: Database, setor: string, mes = nov) {
  return Object.fromEntries(indicadoresPainel(db, mes, setor).map((item) => [item.id, item]));
}

describe("indicadores do painel", () => {
  afterEach(() => vi.useRealTimers());

  it("mostra as fontes de novembro da Vila e do Bora sem chamar unidades de pedidos ou preencher dezembro com a meta", () => {
    const db = base();
    db.dnas = [{ ...novoDNA("bora", nov), faturamento: 500_000, tipoFaturamento: "meta",
      fixos: [{ id: "bora-fixos", categoria: "Operação", descricao: "Fixos", valor: 434_655, natureza: "operacional" }],
    }];
    db.alugueis = [{ competencia: nov, valor: 350_000, regra: "fixo", percentuais: { bora: 50, bar: 50 } }];
    db.vendasAnotai = [{
      competencia: nov, periodoAte: "2026-11-30", salaoDesde: "2026-11-01", pedidosExportados: 2045,
      canais: { salao: totais(1368, 8_309_830), retirada: totais(157, 1_488_154), delivery: totais(384, 4_427_434, 448_200) },
      expiradosPorCanal: { salao: totais(0, 0), retirada: totais(8, 81_060), delivery: totais(21, 241_420, 23_600) },
    }];
    db.faturamentosConsolidados = [{ competencia: nov, periodoAte: "2026-11-30", fonte: "anotai", coberturaSalao: "integral", valor: 14_547_898 }];
    db.vendasSetoresEstimadas = [{ competencia: nov, periodoAte: "2026-11-30", relatorioParcial: true, unidadesNoArquivo: 3076,
      setores: [{ restaurante_id: "bora", valor: 840_600, unidades: 220 }],
    }];
    db.fechamentosFinanceiros = [{ restaurante_id: "bora", competencia: nov, descontos: 0, estornos: 0 }];

    const vila = painel(db, "a-vila");
    expect(vila.faturamento).toMatchObject({ valor: 14_547_898, detalhe: expect.stringContaining("cobertura parcial até 30/11") });
    expect(vila.pedidos).toMatchObject({ valor: 1938, detalhe: expect.stringContaining("29 expirados contabilizados") });
    expect(vila.ticket.valor).toBe(7507);
    const bora = painel(db, "bora");
    expect(bora.faturamento).toMatchObject({ valor: 840_600, detalhe: expect.stringMatching(/Estimativa parcial.*220 unidades.*30\/11/) });
    for (const id of ["pedidos", "ticket", "cmv", "contribuicao", "margem", "equilibrio", "caixa"]) {
      expect(bora[id].valor).toBeNull();
    }
    expect(bora.equilibrio.detalhe).toMatch(/6\.096,55/);
    expect(painel(db, "bora", dez).faturamento.valor).toBeNull();
  });

  it("usa o fechamento do DRE para valores e margens, e usa pedido e subtotal da mesma matriz para o ticket", () => {
    const db = base();
    db.dnas = [{ ...novoDNA("bora", nov), cmvReal: 27_000, variaveisReais: 9_000 }];
    db.fechamentosFinanceiros = [
      { restaurante_id: "bora", competencia: nov, receitaBruta: 100_000, descontos: 10_000, estornos: 0, impostos: 9_000, fixos: 15_000 },
    ];
    db.alugueis = [{ competencia: nov, valor: 10_000, regra: "fixo", percentuais: { bora: 50, bar: 50 } }];
    db.vendasAnotai = [{ competencia: nov, salaoDesde: "2026-11-01", pedidosExportados: 38,
      canais: { salao: totais(0, 0), retirada: totais(8, 20_000), delivery: totais(30, 66_000, 5_000) },
    }];
    db.vendasSetorCanal = [{ competencia: nov, linhas: [
      { restaurante_id: "bora", canal: "delivery", subtotal: 46_000, pedidos: 20 },
      { restaurante_id: "bora", canal: "retirada", subtotal: 8_000, pedidos: 6 },
      { restaurante_id: "bar", canal: "delivery", subtotal: 20_000, pedidos: 26 },
      { restaurante_id: "bar", canal: "retirada", subtotal: 12_000, pedidos: 5 },
    ] }];

    const bora = painel(db, "bora");
    expect(bora.faturamento).toMatchObject({ valor: 90_000, aba: "dre", detalhe: expect.stringContaining("abatimentos") });
    expect(bora.pedidos.valor).toBe(26);
    expect(bora.ticket).toMatchObject({ valor: 2077, detalhe: expect.stringContaining("valor do setor por pedido") });
    expect(bora.cmv.valor).toBe(0.3);
    expect(bora.contribuicao.valor).toBe(0.5);
    expect(bora.margem.valor).toBeCloseTo(0.277777);
    expect(bora.equilibrio.valor).toBe(40_000);
    expect(painel(db, "a-vila").pedidos.valor).toBe(38);
    expect(painel(db, "a-vila").ticket.valor).toBe(2263);

    delete db.vendasSetorCanal[0].linhas[1].pedidos;
    expect(painel(db, "bora").pedidos.valor).toBeNull();
    expect(painel(db, "bora").ticket.valor).toBeNull();
    db.vendasSetorCanal[0].desatualizada = true;
    expect(painel(db, "bar").faturamento.valor).toBeNull();
    expect(painel(db, "bar").pedidos.valor).toBeNull();
  });

  it("preserva zeros confirmados e exige abertura por operação para consolidar o caixa", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    const db = base();
    db.dnas = [{ ...novoDNA("bora", nov), faturamento: 0, tipoFaturamento: "realizado", cmvReal: 0 }];
    db.saldosCaixa = [{ restaurante_id: "bora", competencia: nov, saldoCentavos: 0 }];
    db.movimentosCaixa = [
      { id: "1", restaurante_id: "bora", data: "2026-11-01", descricao: "Movimento pago", tipo: "saida", categoria: "Fornecedores", situacao: "realizado", valorCentavos: 500 },
      { id: "2", restaurante_id: "bora", data: "2026-11-02", descricao: "Movimento a pagar", tipo: "saida", categoria: "Fornecedores", situacao: "previsto", valorCentavos: 250 },
    ];
    expect(painel(db, "bora").faturamento.valor).toBe(0);
    expect(painel(db, "bora").cmv.valor).toBeNull();
    expect(painel(db, "bora").caixa.valor).toBe(-500);
    expect(painel(db, "a-vila").caixa.valor).toBeNull();
    db.saldosCaixa.push({ restaurante_id: "bar", competencia: nov, saldoCentavos: 500 });
    expect(painel(db, "a-vila").caixa.valor).toBe(0);
  });
});
