import { Lock, Puzzle, Server } from 'lucide-react';
import { useEffect, type CSSProperties } from 'react';
import { agentIdentity } from '../agents';
import { get } from '../api';
import { AgentIcon } from '../components/AgentIcon';
import { usePreview } from '../components/PreviewDialog';
import { EmptyState, ErrorState, PanelHeader, ScreenHeader, Tag, plural } from '../components/ui';
import { tildePath } from '../preview';
import type { AgentInfo, Inventory, McpInfo, PluginInfo } from '../types';
import { useApi } from '../useApi';
import { pluginSections, splitPluginId } from './maint-data';

const load = () => get<Inventory>('/api/inventory');

/** Plugins of each agent (on/off through the preview where the panel may edit the config) and the MCP servers, read-only. */
export function Plugins() {
  const res = useApi(load);
  const preview = usePreview();
  useEffect(() => {
    if (res.data) preview.setMeta(res.data);
  }, [res.data, preview]);

  if (res.error && !res.data) {
    return (
      <>
        <ScreenHeader title="Plugins" />
        <ErrorState error={res.error} onRetry={res.reload} />
      </>
    );
  }
  if (!res.data) {
    return (
      <div aria-busy="true" aria-label="Carregando os plugins">
        <ScreenHeader title="Plugins" subtitle={<span className="skeleton inline-block h-3.5 w-56 align-middle" />} />
        <div className="skeleton h-48 w-full" />
        <div className="skeleton mt-4 h-32 w-full" />
      </div>
    );
  }

  const inv = res.data;
  const sections = pluginSections(inv);
  const active = inv.plugins.filter((p) => p.enabled).length;

  return (
    <>
      <ScreenHeader
        title="Plugins"
        subtitle={
          inv.plugins.length === 0
            ? 'Nenhum plugin instalado'
            : `${plural(inv.plugins.length, 'plugin', 'plugins')}, ${plural(active, 'ativo', 'ativos')} · ${plural(inv.mcp.length, 'servidor MCP', 'servidores MCP')}`
        }
      />
      {res.error && (
        <div className="mb-4">
          <ErrorState error={res.error} onRetry={res.reload} />
        </div>
      )}
      <div className="flex flex-col gap-4">
        {sections.length === 0 ? (
          <section className="panel">
            <EmptyState icon={Puzzle} title="Nenhum plugin encontrado">
              Os plugins instalados no Claude Code (settings.json) e no Codex (config.toml) aparecem aqui.
            </EmptyState>
          </section>
        ) : (
          sections.map((s) => <AgentPlugins key={s.agent.id} agent={s.agent} plugins={s.plugins} home={inv.home} />)
        )}
        <McpServers servers={inv.mcp} agents={inv.agents} />
      </div>
    </>
  );
}

function AgentPlugins({ agent, plugins, home }: { agent: AgentInfo; plugins: PluginInfo[]; home: string }) {
  const preview = usePreview();
  const color = agentIdentity(agent.id, agent.color).color;
  const hid = `plugins-${agent.id}`;
  const editable = plugins.some((p) => p.togglable);
  return (
    <section className="panel" aria-labelledby={hid}>
      <div className="flex h-11 items-center gap-2.5 border-b border-line px-4">
        <AgentIcon id={agent.id} color={agent.color} size="sm" />
        <h2 id={hid} className="text-sm font-semibold text-fg">
          {agent.name}
        </h2>
        <span className="num text-xs text-fg-3">{plugins.length}</span>
        {!editable && <Tag icon={Lock}>somente leitura</Tag>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <thead>
            <tr className="text-xs text-fg-3">
              <th scope="col" className="px-4 py-2 font-medium">
                Nome
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Marketplace
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Versão
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Skills
              </th>
              <th scope="col" className="w-28 px-4 py-2 font-medium">
                Ativo
              </th>
            </tr>
          </thead>
          <tbody>
            {plugins.map((p) => {
              const { name, marketplace } = splitPluginId(p.id);
              return (
                <tr key={p.id} className="border-t border-line">
                  <th scope="row" className="px-4 py-2 font-medium text-fg">
                    <span className="block">{name}</span>
                    {p.installPath && (
                      <span className="block max-w-[14rem] truncate font-mono xl:max-w-[20rem] text-2xs font-normal text-fg-3" title={p.installPath}>
                        {tildePath(p.installPath, home)}
                      </span>
                    )}
                  </th>
                  <td className="px-3 py-2 whitespace-nowrap text-fg-2">{marketplace ?? <span className="text-fg-3">—</span>}</td>
                  <td className="num px-3 py-2 font-mono text-xs text-fg-2">{p.version ?? <span className="text-fg-3">—</span>}</td>
                  <td className="num px-3 py-2 text-right text-fg-2">{p.skillCount}</td>
                  <td className="px-4 py-2">
                    <span className="flex items-center gap-2">
                      {p.togglable && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={p.enabled}
                          aria-label={`${p.enabled ? 'Desativar' : 'Ativar'} o plugin ${name} no ${agent.name}`}
                          title={`${p.enabled ? 'Desativar' : 'Ativar'} (abre a prévia)`}
                          className="switch"
                          style={{ '--agent': color } as CSSProperties}
                          onClick={() =>
                            preview.open({
                              requests: [
                                {
                                  op: 'togglePlugin',
                                  agent: agent.id,
                                  pluginId: p.id,
                                  enabled: !p.enabled,
                                },
                              ],
                            })
                          }
                        />
                      )}
                      <span className={`text-xs ${p.enabled ? 'text-fg' : 'text-fg-3'}`}>{p.enabled ? 'Ativo' : 'Inativo'}</span>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function McpServers({ servers, agents }: { servers: McpInfo[]; agents: AgentInfo[] }) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  return (
    <section className="panel" aria-labelledby="mcp-title">
      <PanelHeader id="mcp-title" title="Servidores MCP">
        <Tag icon={Lock}>somente leitura</Tag>
      </PanelHeader>
      {servers.length === 0 ? (
        <EmptyState icon={Server} title="Nenhum servidor MCP configurado">
          Os servidores de ~/.claude.json e do config.toml do Codex aparecem aqui, só para consulta.
        </EmptyState>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead>
                <tr className="text-xs text-fg-3">
                  <th scope="col" className="px-4 py-2 font-medium">
                    Agente
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Nome
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Comando
                  </th>
                </tr>
              </thead>
              <tbody>
                {servers.map((s) => {
                  const a = byId.get(s.agent);
                  return (
                    <tr key={`${s.agent}:${s.name}`} className="border-t border-line">
                      <td className="px-4 py-2">
                        <span className="flex items-center gap-2 text-fg-2">
                          <AgentIcon id={s.agent} color={a?.color} size="sm" />
                          {a?.name ?? s.agent}
                        </span>
                      </td>
                      <th scope="row" className="px-3 py-2 font-medium text-fg">
                        {s.name}
                      </th>
                      <td className="px-4 py-2 font-mono text-xs text-fg-2 [overflow-wrap:anywhere]">
                        {s.command ?? <span className="text-fg-3">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-2 text-xs text-fg-3">
            Valores sensíveis aparecem mascarados. Para mudar um servidor, edite o arquivo do agente.
          </p>
        </>
      )}
    </section>
  );
}
