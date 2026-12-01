import type { PendenciaFicha } from "@/lib/pendencias-ficha";

function ItensPendentes({ pendencias }: { pendencias: PendenciaFicha[] }) {
  return (
    <ul className="mt-1 list-disc space-y-1 pl-4">
      {pendencias.map(({ caminho, mensagem }, indice) => {
        const nomes = caminho.length > 1 ? caminho.slice(1) : caminho;
        return (
          <li key={`${nomes.join(" › ")} · ${mensagem} · ${indice}`}>
            <strong>{nomes.join(" › ")}</strong> · {mensagem}
          </li>
        );
      })}
    </ul>
  );
}

export function ListaPendenciasFicha({
  pendencias,
  titulo = "O que falta para calcular o custo",
  descricao,
  limite,
}: {
  pendencias: PendenciaFicha[];
  titulo?: string;
  descricao?: string;
  limite?: number;
}) {
  if (!pendencias.length) return null;
  const primeiras = pendencias.slice(0, limite ?? pendencias.length);
  const outras = pendencias.slice(primeiras.length);
  return (
    <section className="notice warning" aria-label={titulo}>
      <h3>{titulo}</h3>
      {descricao && <p>{descricao}</p>}
      <ItensPendentes pendencias={primeiras} />
      {outras.length > 0 && (
        <details className="mt-2">
          <summary>{outras.length === 1 ? "Ver mais 1 pendência" : `Ver mais ${outras.length} pendências`}</summary>
          <ItensPendentes pendencias={outras} />
        </details>
      )}
    </section>
  );
}
