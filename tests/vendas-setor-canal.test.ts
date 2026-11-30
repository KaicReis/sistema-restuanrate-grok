import { expect, it } from "vitest";
import { importarVendasSetorCanal, lerVendasRealizadasAnotai, registrarVendasRealizadasAnotai } from "../src/lib/vendas-setor-canal";
import type { VendaAnotaiMensal } from "../src/lib/vendas-anotai";
import { resumoVendas } from "../src/lib/resumo-vendas";
import { validarBackup } from "../src/lib/storage";
import { criarBase } from "../src/lib/storage/seed";

const setores = [
  { id: "nativos", nome: "Nativo’s Sushi" },
  { id: "bar", nome: "Bar" },
  { id: "bora", nome: 'Bora Burguer, "Casa"' },
];

const referencia: VendaAnotaiMensal = {
  competencia: "2026-11",
  salaoDesde: "2026-11-01",
  periodoAte: "2026-11-21",
  pedidosExportados: 5,
  canais: {
    salao: { pedidos: 2, subtotal: 14_630, frete: 0, total: 14_630 },
    delivery: { pedidos: 1, subtotal: 9_037, frete: 1_000, total: 10_037 },
    retirada: { pedidos: 1, subtotal: 1_590, frete: 0, total: 1_590 },
  },
};

const pedidosCsv = [
  "pedido;data;canal;subtotal_sem_frete",
  "100;01/11/2026;salao;129,30",
  "100;02/11/2026;delivery;90,37",
  "101;03/11/2026;retirada;15,90",
  "102;04/11/2026;salao;17,00",
].join("\r\n");

const itensCsv = [
  "pedido,data,setor,valor_liquido",
  "100,2026-11-01,nativos,69.40",
  "100,2026-11-01,nativos,20.00",
  "100,2026-11-01, Bar ,39.90",
  '100,2026-11-02,"Bora Burguer, ""Casa""",70.37',
  "100,2026-11-02,bar,20.00",
  "101,2026-11-03,bora,15.90",
  "102,2026-11-04,Nativo’s Sushi,17.00",
].join("\n");

const importar = (override?: Partial<Parameters<typeof importarVendasSetorCanal>[0]>) =>
  importarVendasSetorCanal({ pedidosCsv, itensCsv, setores, referencia, ...override });

it("atualiza o realizado e o consolidado com um CSV de pedidos e sinaliza o detalhamento anterior", () => {
  const db = criarBase();
  db.vendasAnotai = [referencia];
  db.vendasSetorCanal = [importar()];
  const csv = [
    "Número do Pedido,Data,Retirada,Subtotal (Total - Valor do frete),Valor do frete,Valor total,Status",
    "110,28/11/2026,Delivery,30,10,40,Finalizado",
    "111,30/11/2026,Delivery,50,10,60,Produção",
    "112,29/11/2026,Delivery,20,10,30,Pedido online expirado",
  ].join("\n");
  const importacao = lerVendasRealizadasAnotai(csv, "2026-11", false, referencia);
  expect(importacao).toMatchObject({ abertos: 1, expiradosPendentes: 1, venda: { pedidosExportados: 3 } });
  expect(() => lerVendasRealizadasAnotai(csv, "2026-11", true, referencia)).toThrow("pedidos em aberto");
  registrarVendasRealizadasAnotai(db, importacao.venda);
  expect(validarBackup(db)).toBeDefined();
  expect(db.faturamentosConsolidados).toMatchObject([{ valor: 3000, periodoAte: "2026-11-30" }]);
  expect(resumoVendas(db, "2026-11", "a-vila")).toMatchObject({ total: 3000, matrizDesatualizada: true });
  expect(resumoVendas(db, "2026-11", "bar").total).toBeNull();
});

it("carrega apenas expirados já contabilizados no realizado e na matriz", () => {
  const comPagos: VendaAnotaiMensal = {
    ...referencia,
    expiradosPorCanal: {
      delivery: { pedidos: 1, subtotal: 2_000, frete: 1_000, total: 3_000 },
      retirada: { pedidos: 0, subtotal: 0, frete: 0, total: 0 },
      salao: { pedidos: 0, subtotal: 0, frete: 0, total: 0 },
    },
  };
  const csv = [
    "Número do Pedido,Data,Retirada,Subtotal (Total - Valor do frete),Valor do frete,Valor total,Status",
    "112,29/11/2026,Delivery,40,10,50,Pedido online expirado",
    "111,22/11/2026,Delivery,20,10,30,Pedido online expirado",
    "110,28/11/2026,Delivery,30,10,40,Finalizado",
  ].join("\n");
  const { venda, expiradosPendentes } = lerVendasRealizadasAnotai(csv, "2026-11", false, comPagos);
  expect(expiradosPendentes).toBe(1);
  expect(venda.expiradosPorCanal).toEqual(comPagos.expiradosPorCanal);
  expect(importar({
    referencia: venda, pedidosCsv: csv,
    itensCsv: "pedido,data,setor,valor_liquido\n110,28/11/2026,bora,30\n111,22/11/2026,bora,20",
  }).linhas).toEqual([{ restaurante_id: "bora", canal: "delivery", pedidos: 2, subtotal: 5000 }]);
});

it("cruza pedido e data, distribui pedidos mistos e agrega os valores líquidos sem frete", () => {
  const resultado = importar();

  expect(resultado).toMatchObject({ competencia: "2026-11", periodoAte: "2026-11-21" });
  expect(resultado.linhas).toHaveLength(5);
  expect(resultado.linhas).toEqual(expect.arrayContaining([
    { restaurante_id: "nativos", canal: "salao", subtotal: 10_640, pedidos: 2 },
    { restaurante_id: "bar", canal: "salao", subtotal: 3_990, pedidos: 1 },
    { restaurante_id: "bora", canal: "delivery", subtotal: 7_037, pedidos: 1 },
    { restaurante_id: "bar", canal: "delivery", subtotal: 2_000, pedidos: 1 },
    { restaurante_id: "bora", canal: "retirada", subtotal: 1_590, pedidos: 1 },
  ]));
});

it("aceita o CSV do Anotaí, usa seu subtotal e ignora cancelamentos e descontos informativos", () => {
  const pedidosAnotai = [
    "Número do Pedido,Data,Retirada,Subtotal (Total - Valor do frete),Valor do frete,Valor total,Descontos (Apenas Informativo),Status",
    "100,01/11/2026,Consumido no estabelecimento,129.30,0,129.30,0,Finalizado",
    "100,02/11/2026,Delivery,90.37,10,100.37,5,Finalizado",
    "101,03/11/2026,Retirado no estabelecimento,15.90,0,15.90,0,Finalizado",
    "102,04/11/2026,Consumido no estabelecimento,17,0,17,0,Finalizado",
    "103,04/11/2026,Delivery,13.50,10,23.50,0,Cancelado",
  ].join("\n");

  expect(importar({ pedidosCsv: pedidosAnotai })).toEqual(importar());
});

it("rejeita um pedido repetido no mesmo dia", () => {
  expect(() => importar({
    pedidosCsv: pedidosCsv + "\r\n100;01/11/2026;salao;129,30",
  })).toThrow();
});

it("rejeita um item órfão mesmo quando o número do pedido existe em outra data", () => {
  expect(() => importar({
    itensCsv: itensCsv.replace("100,2026-11-02,bar", "100,2026-11-03,bar"),
  })).toThrow();
});

it("rejeita um pedido sem itens", () => {
  expect(() => importar({
    itensCsv: itensCsv.replace("\n101,2026-11-03,bora,15.90", ""),
  })).toThrow();
});

it("rejeita um setor que não pertence às operações disponíveis", () => {
  expect(() => importar({
    itensCsv: itensCsv.replace("102,2026-11-04,Nativo’s Sushi", "102,2026-11-04,Outra operação"),
  })).toThrow();
});

it("rejeita valores de itens diferentes do subtotal de cada pedido, mesmo com a mesma soma por canal", () => {
  expect(() => importar({
    itensCsv: itensCsv.replace("69.40", "70.40").replace("17.00", "16.00"),
  })).toThrow();
});

it("rejeita divergência na quantidade de pedidos por canal, mesmo com a mesma contagem total", () => {
  expect(() => importar({
    referencia: {
      ...referencia,
      canais: {
        ...referencia.canais,
        salao: { ...referencia.canais.salao, pedidos: 1 },
        delivery: { ...referencia.canais.delivery, pedidos: 2 },
      },
    },
  })).toThrow();
});

it("rejeita divergência no subtotal por canal, mesmo com o mesmo faturamento consolidado", () => {
  expect(() => importar({
    referencia: {
      ...referencia,
      canais: {
        ...referencia.canais,
        salao: { ...referencia.canais.salao, subtotal: 14_629, total: 14_629 },
        delivery: { ...referencia.canais.delivery, subtotal: 9_038, total: 10_038 },
      },
    },
  })).toThrow();
});

it("rejeita pedidos após a data final de uma competência parcial", () => {
  expect(() => importar({
    pedidosCsv: pedidosCsv.replace("03/11/2026", "22/11/2026"),
    itensCsv: itensCsv.replace("2026-11-03", "2026-11-22"),
  })).toThrow();
});

const produtos = [
  { nome: "Temáki de Salmão", restaurante_id: "nativos" },
  { nome: "Joy", restaurante_id: "nativos" },
  { nome: "Cerveja 350", restaurante_id: "bar" },
  { nome: "Cerveja 600", restaurante_id: "bar" },
  { nome: "Hambúrguer", restaurante_id: "bora" },
  { nome: "Batata", restaurante_id: "bora" },
];
const itensComProdutos = [
  "pedido;data;produto;valor_liquido",
  "100;2026-11-01;TEMAKI   de Salmão;69,40",
  "100;2026-11-01;Joy;20,00",
  "100;2026-11-01;Cerveja 350;39,90",
  "100;2026-11-02;Hambúrguer;70,37",
  "100;2026-11-02;Cerveja 600;20,00",
  "101;2026-11-03;Batata;15,90",
  "102;2026-11-04;Joy;17,00",
].join("\n");

it("classifica pelo catálogo, mantém a modalidade e separa os itens da mesma mesa", () => {
  expect(importar({ itensCsv: itensComProdutos, produtos })).toEqual(importar());
});
it("não adivinha uma variação ou produto identificado por nome aproximado", () => {
  expect(() => importar({ itensCsv: itensComProdutos.replace("Cerveja 350", "Cerveja 355"), produtos })).toThrow(/não cadastrado/u);
});
it("bloqueia duplicidade de nome entre setores", () => {
  const ambiguos = [...produtos, { nome: "Cerveja 350", restaurante_id: "nativos" }];
  expect(() => importar({ itensCsv: itensComProdutos, produtos: ambiguos })).toThrow(/em mais de um setor/u);
});
it("rejeita setor fora das operações ativas", () => {
  const comItemInativo = produtos.map((p) => p.nome === "Joy" ? { ...p, restaurante_id: "a-vila" } : p);
  expect(() => importar({ itensCsv: itensComProdutos, produtos: comItemInativo })).toThrow(/sem setor ativo/u);
});
it("não aceita setor manual contrário ao catálogo na mesma linha", () => {
  const [cabecalho, primeiro, ...resto] = itensComProdutos.split("\n");
  const csv = [cabecalho + ";setor", primeiro + ";bar", ...resto.map((x) => x + ";")].join("\n");
  expect(() => importar({ itensCsv: csv, produtos })).toThrow(/diverge do setor/u);
});
it("continua exigindo reconciliação centavo a centavo por pedido", () => {
  expect(() => importar({
    itensCsv: itensComProdutos.replace("69,40", "70,40").replace("17,00", "16,00"),
    produtos,
  })).toThrow(/subtotal.*sem frete/u);
});

it("aplica no CSV a mesma classificação revisada de Long neck para o Bar", () => {
  const itens = itensComProdutos.replace("Cerveja 350", "Long neck");
  const dupla = [...produtos, { nome: "Long neck", restaurante_id: "nativos" }, { nome: "Long neck", restaurante_id: "bar" }];
  expect(importar({ itensCsv: itens, produtos: dupla })).toEqual(importar());
  expect(() => importar({ itensCsv: itens, produtos: dupla.slice(0, -1) })).toThrow(/cadastro único no Bar/u);
});
