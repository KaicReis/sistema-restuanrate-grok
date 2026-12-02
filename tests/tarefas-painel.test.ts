import { describe, expect, it } from "vitest";
import { tarefasPainel } from "../src/lib/tarefas-painel";
import type { Database, DNA, Insumo, Produto } from "../src/lib/types";
import type { VendaAnotaiMensal } from "../src/lib/vendas-anotai";

const novembro = "2026-11";
const hoje = "2026-12-10";
const zero = { pedidos: 0, subtotal: 0, frete: 0, total: 0 };
const venda: VendaAnotaiMensal = {
  competencia: novembro, salaoDesde: "2026-11-01", pedidosExportados: 1,
  canais: { delivery: { pedidos: 1, subtotal: 2400, frete: 0, total: 2400 }, retirada: zero, salao: zero },
};
const dna: DNA = {
  id: "dna", restaurante_id: "bora", competencia: novembro, faturamento: 0,
  tipoFaturamento: "meta", fixos: [], imposto: 10, margem: 30,
};

function base(): Database {
  return {
    version: 2, dnas: [], canais: [], insumos: [], produtos: [], precos: [],
    restaurantes: [
      { id: "a-vila", nome: "A Vila", regime: "Simples", grupo: true },
      { id: "bora", nome: "Bora", regime: "Simples" },
      { id: "nativos", nome: "Nativo’s", regime: "Simples" },
    ],
  };
}

function insumo(id: string, valores: Partial<Insumo> = {}): Insumo {
  return { id, nome: id, restaurante_id: "bora", quantidade: 1, unidade: "un", rendimento: 100, preco: 100, ...valores };
}

function produto(id: string, insumoId: string): Produto {
  return { id, nome: id, restaurante_id: "bora", rendimento: 1, embalagem: 0, itens: [{ insumo_id: insumoId, quantidade: 1, perda: 0 }] };
}

describe("tarefas automáticas do Painel", () => {
  it("agrupa a conciliação da Vila, explicita período parcial e cifra estimada e guia até os CSVs", () => {
    const db = base();
    db.vendasAnotai = [{ ...venda, salaoDesde: undefined, periodoAte: "2026-11-21" }];
    db.vendasSetoresEstimadas = [{ competencia: novembro, unidadesNoArquivo: 1, setores: [{ restaurante_id: "bora", unidades: 1, valor: 3000 }] }];
    const relatorios = () => tarefasPainel(db, novembro, "a-vila", hoje).filter((t) => t.aba === "relatorios");
    expect(relatorios()).toEqual([expect.objectContaining({
      titulo: "Conciliar vendas por operação e canal", operacaoId: "a-vila", prioridade: "revisar",
      detalhe: expect.stringMatching(/CSVs de pedidos e itens.*21\/11\/2026.*Sem cobertura do salão.*estimativa a preços de referência/),
    })]);

    db.vendasSetorCanal = [{ competencia: novembro, linhas: [{ restaurante_id: "bora", canal: "delivery", subtotal: 2400 }], desatualizada: true }];
    expect(relatorios()).toEqual([expect.objectContaining({ titulo: "Atualizar a conciliação das vendas", prioridade: "urgente" })]);
    expect(tarefasPainel(db, novembro, "bora", hoje).find((t) => t.aba === "relatorios")?.operacaoId).toBe("a-vila");

    db.vendasSetorCanal[0].desatualizada = false;
    expect(relatorios()).toEqual([expect.objectContaining({ titulo: "Completar a cobertura das vendas" })]);

    db.vendasAnotai = [venda];
    expect(relatorios()).toEqual([]);
  });

  it("pede a importação faltante mesmo quando há estimativa e respeita um relatório inteiro com zero pedidos", () => {
    const db = base();
    db.vendasSetoresEstimadas = [{ competencia: novembro, unidadesNoArquivo: 1, setores: [{ restaurante_id: "bora", unidades: 1, valor: 2400 }] }];
    expect(tarefasPainel(db, novembro, "bora", hoje).find((t) => t.aba === "relatorios")).toMatchObject({
      titulo: "Importar pedidos do Anotaí", detalhe: expect.stringContaining("estimativa"),
    });
    expect(tarefasPainel(db, novembro, "bora", hoje).find((t) => t.aba === "dre")?.detalhe)
      .toMatch(/vendas brutas estimadas somam R\$\s*24,00/);
    db.vendasAnotai = [{ competencia: novembro, pedidosExportados: 0, canais: { delivery: zero, retirada: zero, salao: zero } }];
    expect(tarefasPainel(db, novembro, "a-vila", hoje).filter((t) => t.aba === "relatorios")).toEqual([]);
    expect(tarefasPainel(db, "2027-01", "a-vila", hoje)).toEqual([]);
  });

  it("aponta campos DRE faltantes preservando impostos e descontos zerados e os fixos recorrentes", () => {
    const db = base();
    db.dnas = [{ ...dna, competencia: "2026-10", fixosConfigurados: true }, { ...dna, cmvReal: 0 }];
    db.fechamentosFinanceiros = [{ restaurante_id: "bora", competencia: novembro, receitaBruta: 2400, descontos: 0, impostos: 0 }];
    const dre = () => tarefasPainel(db, novembro, "a-vila", hoje).filter((t) => t.aba === "dre");
    expect(dre()).toEqual([expect.objectContaining({
      operacaoId: "bora", detalhe: "Preencha estornos e devoluções e despesas variáveis reais no DNA para apurar o resultado do mês.",
    })]);
    db.fechamentosFinanceiros[0].estornos = 0;
    db.dnas[1].variaveisReais = 0;
    expect(dre()).toEqual([]);

    db.fechamentosFinanceiros[0].receitaBruta = 0;
    expect(dre()).toEqual([]);
  });

  it("conta somente insumos ativos pendentes na competência e separa fichas de receitas da casa", () => {
    const db = base();
    db.insumos = [insumo("Farinha", {
      historicoPrecos: { "2026-12": { preco: 100, unidade: "un", quantidade: 1, rendimento: 100 } },
    }), insumo("Pepino", { precoPendente: true, arquivado: true }), insumo("Queijo", { preco: 0 })];
    db.produtos = [produto("Pão", "Farinha"), produto("Sanduíche", "Queijo")];
    db.receitas = [{ id: "molho", nome: "Molho", restaurante_id: "bora", unidade: "g", rendimento: 50, perda: 0, itens: [] }];
    const original = structuredClone(db);
    expect(tarefasPainel(db, novembro, "bora", hoje)).toEqual([
      expect.objectContaining({ titulo: "1 insumo com preço pendente", detalhe: expect.stringMatching(/^Farinha\./), filtro: "pendentes" }),
      expect.objectContaining({ titulo: "1 ficha técnica pendente", detalhe: expect.stringMatching(/^Pão\./), filtro: "pendentes" }),
      expect.objectContaining({ titulo: "1 receita da casa pendente", filtro: "pendentes" }),
    ]);
    expect(tarefasPainel(db, "2026-12", "bora", hoje).map((t) => t.aba)).toEqual(["receitas"]);
    expect(tarefasPainel(db, novembro, "nativos", hoje)).toEqual([]);
    expect(db).toEqual(original);
  });

  it("só inclui altas de insumos que afetam fichas e agrega fichas repetidas", () => {
    const db = base();
    const historicoPrecos = {
      "2026-10": { preco: 100, unidade: "un" as const, quantidade: 1, rendimento: 100 },
      [novembro]: { preco: 140, unidade: "un" as const, quantidade: 1, rendimento: 100 },
    };
    db.insumos = [insumo("Farinha", { historicoPrecos }), insumo("Sal", { historicoPrecos }), insumo("Reserva", { historicoPrecos })];
    db.receitas = [{
      id: "massa", nome: "Massa", restaurante_id: "bora", unidade: "un", rendimento: 1, perda: 0,
      itens: [{ insumo_id: "Farinha", quantidade: 1, perda: 0 }, { insumo_id: "Sal", quantidade: 1, perda: 0 }],
    }];
    db.produtos = [{ ...produto("Pão", ""), itens: [{ insumo_id: "", receita_id: "massa", quantidade: 1, perda: 0 }] }];
    expect(tarefasPainel(db, novembro, "a-vila", hoje)).toEqual([expect.objectContaining({
      titulo: "Revisar altas de preço nos insumos", detalhe: "Farinha e Sal. A alta afeta 1 ficha técnica.",
    })]);
  });

  it("somente contabiliza saídas previstas que venceram e mantém contas anteriores no mês atual", () => {
    const db = base();
    const saida = { restaurante_id: "bora", tipo: "saida" as const, categoria: "Fornecedores" as const,
      descricao: "Fornecedor", situacao: "previsto" as const, valorCentavos: 1000 };
    db.movimentosCaixa = [
      { ...saida, id: "1", data: "2026-11-30" }, { ...saida, id: "2", data: "2026-12-09" },
      { ...saida, id: "3", data: hoje }, { ...saida, id: "4", data: "2026-12-09", situacao: "realizado" },
      { ...saida, id: "5", data: "2026-12-09", tipo: "entrada", categoria: "Cartão" },
      { ...saida, id: "6", data: "2026-11-30", restaurante_id: "nativos" },
    ];
    expect(tarefasPainel(db, "2026-12", "bora", hoje)[0]).toMatchObject({
      titulo: "2 contas vencidas", detalhe: expect.stringContaining("20,00"), prioridade: "urgente", filtro: "vencidas",
    });
    expect(tarefasPainel(db, novembro, "a-vila", hoje).filter((t) => t.aba === "fluxo-caixa")).toEqual([
      expect.objectContaining({ operacaoId: "bora", titulo: "1 conta vencida" }),
      expect.objectContaining({ operacaoId: "nativos", titulo: "1 conta vencida" }),
    ]);
  });

  it("detecta preço salvo que não paga custos e taxas mesmo sem faturamento, fixos ou imposto de referência", () => {
    const db = base();
    db.dnas = [{ ...dna, imposto: 20 }];
    db.insumos = [insumo("Pão"), insumo("Creativo", { precoPendente: true })];
    db.produtos = [produto("X-Burguer", "Pão"), produto("Pendente", "Creativo")];
    const canal = { id: "entrega", restaurante_id: "bora", competencia: novembro, nome: "Aplicativo", embalagem: null, custoUnidade: 0,
      taxas: [{ id: "taxa", descricao: "Comissão", percentual: 50 }] };
    db.canais = [canal, { ...canal, id: "salao", nome: "Salão", taxas: [] }];
    db.precos = [
      { id: "1", restaurante_id: "bora", canal_id: "entrega", produto_id: "X-Burguer", valor: 150 },
      { id: "2", restaurante_id: "bora", canal_id: "salao", produto_id: "X-Burguer", valor: 110 },
      { id: "3", restaurante_id: "bora", canal_id: "entrega", produto_id: "Pendente", valor: 1 },
    ];
    expect(tarefasPainel(db, novembro, "bora", hoje)[0]).toMatchObject({
      titulo: "1 preço com contribuição negativa", detalhe: expect.stringMatching(/^X-Burguer \(Aplicativo\)/),
      prioridade: "urgente", aba: "precos",
    });
  });
});
