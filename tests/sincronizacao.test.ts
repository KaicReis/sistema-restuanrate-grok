import { describe, expect, it } from "vitest";
import { conciliarDados } from "../src/lib/sincronizacao";
import type { Database } from "../src/lib/types";

const base: Database = {
  version: 2,
  restaurantes: [
    { id: "bora", nome: "Bora", regime: "Simples" },
    { id: "bar", nome: "Bar", regime: "Simples" },
  ],
  dnas: [], canais: [], insumos: [], produtos: [], precos: [],
  alugueis: [
    { competencia: "2026-10", regra: "fixo", valor: 50_000, percentuais: {} },
    { competencia: "2026-11", regra: "fixo", valor: 50_000, percentuais: {} },
  ],
};

describe("Conciliação entre revisões", () => {
  it("mantém alterações simultâneas em registros diferentes e a ordem da nuvem", () => {
    const local = structuredClone(base);
    const remoto = structuredClone(base);
    local.restaurantes[0].nome = "Bora Burguer’s";
    // O jsonb devolve as propriedades em ordem diferente.
    remoto.restaurantes[0] = { regime: "Simples", nome: "Bora", id: "bora" };
    remoto.restaurantes[1].nome = "Bar da Vila";
    remoto.restaurantes.reverse();
    local.alugueis![0].valor = 51_000;
    remoto.alugueis![1].valor = 52_000;
    const resultado = conciliarDados(base, local, remoto);
    expect(resultado?.restaurantes.map(({ nome }) => nome)).toEqual(["Bar da Vila", "Bora Burguer’s"]);
    expect(resultado?.alugueis?.map(({ valor }) => valor)).toEqual([51_000, 52_000]);
  });

  it("interrompe a conciliação quando duas revisões editam o mesmo registro", () => {
    const local = structuredClone(base);
    const remoto = structuredClone(base);
    local.restaurantes[0].nome = "Bora Burguer’s";
    remoto.restaurantes[0].regime = "Outro";
    expect(conciliarDados(base, local, remoto)).toBeNull();
    local.restaurantes[0].nome = "Bora";
    local.alugueis![1].valor = 51_000;
    remoto.alugueis![1].valor = 52_000;
    expect(conciliarDados(base, local, remoto)).toBeNull();
  });

  it("não cria conflito quando o JSON omite campos opcionais indefinidos", () => {
    const anterior = structuredClone(base);
    anterior.insumos.push({
      id: "queijo", restaurante_id: "bora", nome: "Queijo", unidade: "kg",
      quantidade: 1, preco: 2000, rendimento: 100, unidadesNaCompra: undefined,
      historicoPrecos: {
        "2026-10": {
          unidade: "kg", quantidade: 1, preco: 2000, rendimento: 100,
          unidadesNaCompra: undefined,
        },
      },
    });
    const local = structuredClone(anterior);
    local.insumos[0].nome = "Queijo cheddar";
    const remoto: Database = JSON.parse(JSON.stringify(anterior));
    remoto.restaurantes[1].nome = "Bar da Vila";

    const resultado = conciliarDados(anterior, local, remoto);
    expect(resultado?.insumos[0].nome).toBe("Queijo cheddar");
    expect(resultado?.restaurantes[1].nome).toBe("Bar da Vila");
  });

  it("interrompe a conciliação de duas notas novas com a mesma chave fiscal", () => {
    const chave = "12".repeat(22);
    const compra = {
      id: "local", restaurante_id: "bora", fornecedor: "Mercado", data: "2026-11-30",
      chave, itens: [{ nome: "Patinho", quantidade: 1, unidade: "kg" as const, total: 58, valorUnitario: 58 }],
    };
    const local = { ...base, compras: [compra] };
    const notaRemota = { ...compra, id: "remota", chave: `NFe${chave.slice(0, 22)} ${chave.slice(22)}` };
    const remoto = { ...base, compras: [notaRemota] };

    expect(conciliarDados(base, local, remoto)).toBeNull();
    expect(conciliarDados(base, local, local)?.compras).toEqual([compra]);
    expect(conciliarDados(base, local, { ...base, compras: [{ ...notaRemota, chave: "34".repeat(22) }] })?.compras).toHaveLength(2);

    const legado = { ...base, compras: [compra, notaRemota] };
    const revisao = structuredClone(legado);
    revisao.restaurantes[0].nome = "Bora Burguer’s";
    expect(conciliarDados(legado, revisao, legado)?.compras).toEqual(legado.compras);
  });

  it("preserva uma exclusão quando o registro foi mantido do outro lado", () => {
    const local = structuredClone(base);
    const remoto = structuredClone(base);
    local.alugueis!.splice(0, 1);
    remoto.alugueis![1].valor = 52_000;
    expect(conciliarDados(base, local, remoto)?.alugueis).toEqual([remoto.alugueis![1]]);
    remoto.alugueis![0].valor = 53_000;
    expect(conciliarDados(base, local, remoto)).toBeNull();
  });
});
