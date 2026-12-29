import type { Connector, ConnectorAuthInput } from "@t3tools/contracts/connectors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import * as Redacted from "effect/Redacted";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { m } from "~/t4/messages";
import { cn } from "~/lib/utils";
import { ensureLocalApi } from "~/localApi";
import { connectorEnvironment } from "~/state/connectors";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { MuseTokenSettings } from "../muse/MuseTokenSettings";
import { WebsiteAccessSettingsSection } from "../t4/WebsiteAccessSettingsSection";
import { ConnectorAccess } from "./ConnectorAccess";
import { ConnectorLogo } from "./ConnectorLogo";
import { SecretInput } from "./SecretInput";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  findMatchingPresetConnector,
  MCP_CONNECTOR_PRESETS,
  resolveConnectorBrand,
  type McpConnectorPreset,
} from "./connectorCatalog";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  connectorFailureMessage,
  type ConnectorSignInState,
  type OAuthSignInTarget,
  useConnectorSignIn,
} from "./useConnectorSignIn";

export function ConnectorsSettingsPanel({ children }: { children?: ReactNode }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment?.connection.phase === "connected" ? (
        <EnvironmentConnectors
          key={environment.environmentId}
          environmentId={environment.environmentId}
        >
          {children}
        </EnvironmentConnectors>
      ) : (
        <SettingsSection {...searchableSetting("connectors")}>
          <SettingsRow
            title={gt`Connect an environment to manage its connectors.`}
            description={gt`Connectors live on the machine running T3 Code, so every device and agent there shares them.`}
          />
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

function EnvironmentConnectors({
  environmentId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const navigate = useNavigate();
  const connectors = useEnvironmentQuery(connectorEnvironment.list({ environmentId, input: {} }));
  const canManage = useAtomValue(connectorEnvironment.save.permissionAtom(environmentId));
  const [dialog, setDialog] = useState<{
    readonly open: boolean;
    readonly connector: Connector | null;
    readonly session: number;
  }>({ open: false, connector: null, session: 0 });
  const openDialog = (connector: Connector | null) =>
    setDialog((current) => ({ open: true, connector, session: current.session + 1 }));
  const signIn = useConnectorSignIn(environmentId);
  const savedConnectors = connectors.data?.connectors ?? [];
  const connectGoogle = () =>
    void signIn.start("google").then((failure) => {
      if (failure !== null) {
        toastManager.add({
          type: "error",
          title: m(msg("Google not connected")),
          description: failure,
        });
      }
    });
  const connectService = (target: OAuthSignInTarget) =>
    void signIn.start(target).then((failure) => {
      if (failure !== null) {
        toastManager.add({
          type: "error",
          title: m(msg`${{ service: target.name }} not connected`),
          description: failure,
        });
      }
    });

  return (
    <>
      <SettingsSection
        {...searchableSetting("connectors")}
        description={gt`Shared on this machine. Choose which projects can use each connector.`}
        headerAction={
          <div className="flex flex-wrap gap-2">
            {children ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void navigate({ hash: "mcp-servers", replace: true, resetScroll: false })
                }
              >
                <T>MCP servers</T>
                <ChevronDownIcon aria-hidden />
              </Button>
            ) : null}
            {canManage ? (
              <Button size="xs" variant="outline" onClick={() => openDialog(null)}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Add connector</T>
              </Button>
            ) : null}
          </div>
        }
      >
        {signIn.status === "waiting" ? (
          <SettingsRow
            title={gt`Finish signing in to ${{ service: signIn.service }} in the tab that opened.`}
            description={
              <span>
                <T>Tab didn't open?</T>{" "}
                <a
                  href={signIn.authUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="underline underline-offset-2"
                >
                  <T>
                    Open <Var>{signIn.service}</Var> sign-in
                  </T>
                </a>
              </span>
            }
            control={
              <Button size="xs" variant="ghost" onClick={signIn.cancel}>
                <T context="verb">Cancel</T>
              </Button>
            }
          />
        ) : null}
        {connectors.error ? (
          <SettingsRow title={gt`Could not load connectors`} description={connectors.error} />
        ) : !connectors.data ? (
          <SettingsRow title={gt`Loading connectors…`} role="status" />
        ) : savedConnectors.length === 0 ? (
          <SettingsRow
            title={gt`No connectors yet`}
            description={
              <>
                <T>
                  Pick a service below to sign in with one click, or add any MCP server by its URL.
                </T>{" "}
                <T>Every agent on this machine can then use its tools.</T>
              </>
            }
          />
        ) : (
          savedConnectors.map((connector) => (
            <ConnectorRow
              key={connector.id}
              environmentId={environmentId}
              connector={connector}
              canManage={canManage}
              onReconnect={connectService}
              signingIn={signIn.status !== "idle"}
              onEdit={() =>
                connector.source._tag === "google" ? connectGoogle() : openDialog(connector)
              }
            />
          ))
        )}
      </SettingsSection>
      {canManage ? (
        <QuickConnectSection
          connectors={savedConnectors}
          signInStatus={signIn.status}
          signInService={signIn.service}
          onConnectGoogle={connectGoogle}
          onConnectPreset={({ name, url }) => connectService({ name, url })}
        />
      ) : null}
      {children}
      <MuseTokenSettings environmentId={environmentId} />
      <WebsiteAccessSettingsSection environmentId={environmentId} />
      {canManage ? (
        <ConnectorDialog
          key={dialog.session}
          open={dialog.open}
          onOpenChange={(open) => setDialog((current) => ({ ...current, open }))}
          connector={dialog.connector}
          environmentId={environmentId}
          onSignIn={signIn.start}
        />
      ) : null}
    </>
  );
}

function ConnectorRow(props: {
  readonly environmentId: EnvironmentId;
  readonly connector: Connector;
  readonly canManage: boolean;
  readonly onReconnect: (target: OAuthSignInTarget) => void;
  readonly signingIn: boolean;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const { connector } = props;
  const remove = useAtomCommand(connectorEnvironment.remove, { label: "remove connector" });
  const refresh = useAtomCommand(connectorEnvironment.refresh, { label: "refresh connector" });
  const [refreshing, setRefreshing] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const target = { environmentId: props.environmentId, input: { connectorId: connector.id } };
  const toolCount = connector.tools.length;
  const reconnect =
    connector.source._tag === "mcp" &&
    connector.source.auth._tag === "oauth" &&
    connector.health._tag === "error"
      ? { connectorId: connector.id, name: connector.name, url: connector.source.url }
      : null;

  const confirmRemove = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      m(
        msg`Remove ${{ name: connector.name }}?
Agents lose its tools and its saved credentials are deleted from this machine.`,
      ),
      { variant: "destructive" },
    );
    if (confirmed) await remove(target);
  };

  return (
    <SettingsRow
      icon={<ConnectorLogo brand={resolveConnectorBrand(connector)} />}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{connector.name}</span>
          {connector.health._tag === "error" ? (
            <Badge variant="error">
              <T context="status">Not working</T>
            </Badge>
          ) : (
            <Badge variant="secondary">
              {gt`${plural(
                { count: toolCount },
                {
                  one: part`${{ count: toolCount }} tool`,
                  other: part`${{ count: toolCount }} tools`,
                },
              )}`}
            </Badge>
          )}
        </span>
      }
      description={
        <span className="flex min-w-0 flex-col">
          <span className="truncate">
            {connector.source._tag === "mcp" ? connector.source.url : connector.source.email}
          </span>
          {connector.health._tag === "error" ? (
            <span className="text-destructive">{connector.health.message}</span>
          ) : null}
        </span>
      }
      control={
        props.canManage || toolCount > 0 ? (
          <div className="flex items-center gap-1">
            {props.canManage ? (
              <>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Refresh ${{ name: connector.name }}`}
                  disabled={refreshing}
                  onClick={() => {
                    setRefreshing(true);
                    void refresh(target).finally(() => setRefreshing(false));
                  }}
                >
                  {refreshing ? <Spinner /> : <RefreshCwIcon aria-hidden />}
                </Button>
                {reconnect ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={props.signingIn}
                    onClick={() => props.onReconnect(reconnect)}
                  >
                    <T context="verb">Reconnect</T>
                  </Button>
                ) : null}
                <Button size="xs" variant="ghost" onClick={props.onEdit}>
                  {connector.source._tag === "google" ? (
                    <T context="verb">Reconnect</T>
                  ) : (
                    <T context="verb">Edit</T>
                  )}
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  aria-label={gt`Remove ${{ name: connector.name }}`}
                  onClick={() => void confirmRemove()}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              </>
            ) : null}
            {toolCount > 0 ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-expanded={toolsOpen}
                aria-label={gt`Toggle ${{ name: connector.name }} tools`}
                onClick={() => setToolsOpen((open) => !open)}
              >
                <ChevronDownIcon
                  className={cn("size-3.5 transition-transform", toolsOpen && "rotate-180")}
                  aria-hidden
                />
              </Button>
            ) : null}
          </div>
        ) : null
      }
    >
      {props.canManage ? (
        <ConnectorAccess environmentId={props.environmentId} connector={connector} />
      ) : null}
      {toolsOpen && toolCount > 0 ? (
        <ul className="mt-2 mb-2 max-h-72 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border/60 bg-muted/20">
          {connector.tools.map((tool) => (
            <li key={tool.name} className="flex flex-col gap-0.5 px-3 py-2">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
                  {tool.name}
                </span>
                <Badge size="sm" variant={tool.readOnly ? "secondary" : "outline"}>
                  {tool.readOnly ? (
                    <T context="connector tool access">Read</T>
                  ) : (
                    <T context="connector tool access">Write</T>
                  )}
                </Badge>
              </div>
              {tool.description ? (
                <p className="text-xs leading-normal text-muted-foreground">{tool.description}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </SettingsRow>
  );
}

const AUTH_LABELS = {
  oauth: msg("Sign in with browser"),
  header: msg("API key or token"),
  none: msg("No sign-in"),
} as const;
type AuthKind = keyof typeof AUTH_LABELS;

function ConnectorDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly connector: Connector | null;
  readonly environmentId: EnvironmentId;
  readonly onSignIn: (target: OAuthSignInTarget) => Promise<string | null>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const editing = props.connector;
  const source = editing?.source._tag === "mcp" ? editing.source : undefined;
  const [name, setName] = useState(editing?.name ?? "");
  const [url, setUrl] = useState(source?.url ?? "");
  const [authKind, setAuthKind] = useState<AuthKind>(source?.auth._tag ?? "oauth");
  const [headerName, setHeaderName] = useState(
    source?.auth._tag === "header" ? source.auth.name : "Authorization",
  );
  const [headerValue, setHeaderValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useAtomCommand(connectorEnvironment.save, { reportFailure: false });

  // An edit that keeps header auth may leave the value empty to keep the saved one.
  const keepsSavedValue = source?.auth._tag === "header" && authKind === "header";
  const missing =
    name.trim().length === 0 ||
    !/^https?:\/\/\S+$/i.test(url.trim()) ||
    (authKind === "header" &&
      (headerName.trim().length === 0 || (headerValue.trim().length === 0 && !keepsSavedValue)));

  const submit = async () => {
    if (missing) return;
    setError(null);
    if (authKind === "oauth") {
      setSaving(true);
      const failure = await props.onSignIn({
        ...(editing ? { connectorId: editing.id } : {}),
        name: name.trim(),
        url: url.trim(),
      });
      setSaving(false);
      if (failure === null) props.onOpenChange(false);
      else setError(failure);
      return;
    }
    const auth: ConnectorAuthInput =
      authKind === "none"
        ? { _tag: "none" }
        : {
            _tag: "header",
            name: headerName.trim(),
            ...(headerValue.trim().length > 0 ? { value: Redacted.make(headerValue.trim()) } : {}),
          };
    setSaving(true);
    const result = await save({
      environmentId: props.environmentId,
      input: {
        ...(editing ? { connectorId: editing.id } : {}),
        name: name.trim(),
        url: url.trim(),
        auth,
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: editing
          ? m(msg`${{ name: result.value.name }} updated`)
          : m(msg`${{ name: result.value.name }} connected`),
      });
      props.onOpenChange(false);
    } else {
      setError(connectorFailureMessage(result.cause));
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing ? (
              <T>
                Edit <Var>{editing.name}</Var>
              </T>
            ) : (
              <T>Add connector</T>
            )}
          </DialogTitle>
          <DialogDescription>
            <T>Paste the service's MCP server URL.</T>{" "}
            <T>T3 Code connects to it once and every agent on this machine can use its tools.</T>{" "}
            <T>Credentials stay on this machine.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="connector-name">
                <T context="noun">Name</T>
              </Label>
              <Input
                id="connector-name"
                value={name}
                placeholder={gt`Linear`}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="connector-url">
                <T>MCP server URL</T>
              </Label>
              <Input
                id="connector-url"
                value={url}
                placeholder="https://mcp.linear.app/mcp"
                spellCheck={false}
                onChange={(event) => setUrl(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="connector-auth">
                <T context="noun">Sign-in</T>
              </Label>
              <Select
                value={authKind}
                onValueChange={(value) => {
                  if (value !== null) setAuthKind(value);
                }}
              >
                <SelectTrigger id="connector-auth" aria-label={gt({ context: "noun" })`Sign-in`}>
                  <SelectValue>{messages(AUTH_LABELS[authKind])}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {(Object.keys(AUTH_LABELS) as AuthKind[]).map((kind) => (
                    <SelectItem key={kind} value={kind}>
                      {messages(AUTH_LABELS[kind])}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {authKind === "oauth" ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    T3 Code opens the service's sign-in page and saves the connector when you finish
                    there.
                  </T>
                </p>
              ) : null}
            </div>
            {authKind === "header" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <div className="grid gap-1.5">
                  <Label htmlFor="connector-header-name">
                    <T context="HTTP header">Header</T>
                  </Label>
                  <Input
                    id="connector-header-name"
                    value={headerName}
                    spellCheck={false}
                    onChange={(event) => setHeaderName(event.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="connector-header-value">
                    <T context="noun">Value</T>
                  </Label>
                  <SecretInput
                    id="connector-header-value"
                    configured={keepsSavedValue}
                    placeholder={gt`Bearer sk-…`}
                    value={headerValue}
                    onChange={(event) => setHeaderValue(event.target.value)}
                  />
                </div>
              </div>
            ) : null}
            <button type="submit" hidden />
          </form>
          {error !== null ? (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => props.onOpenChange(false)}>
            <T context="verb">Cancel</T>
          </Button>
          <Button disabled={saving || missing} onClick={() => void submit()}>
            {saving ? <Spinner /> : null}
            {authKind === "oauth" ? (
              saving ? (
                <T>Opening sign-in</T>
              ) : (
                <T context="verb">Sign in</T>
              )
            ) : saving ? (
              <T>Connecting</T>
            ) : editing ? (
              <T context="verb">Save</T>
            ) : (
              <T context="verb">Connect</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function QuickConnectSection(props: {
  readonly connectors: ReadonlyArray<Connector>;
  readonly signInStatus: ConnectorSignInState["status"];
  readonly signInService: string;
  readonly onConnectGoogle: () => void;
  readonly onConnectPreset: (preset: McpConnectorPreset) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const busy = props.signInStatus !== "idle";
  const googleConnected = props.connectors.some((connector) => connector.source._tag === "google");

  return (
    <SettingsSection
      id="quick-connect"
      title={gt`Quick connect`}
      variant="plain"
      className="@container/catalog"
    >
      <div className="grid gap-2 @min-[37rem]/catalog:grid-cols-2">
        <ServiceCard
          brand="google"
          name="Google"
          description={gt`Gmail, Calendar, Drive, Docs, and Contacts`}
          busy={busy}
          connecting={busy && props.signInService === "Google"}
          onConnect={props.onConnectGoogle}
          label={googleConnected ? <T>Add account</T> : <T>Connect Google</T>}
        />
        {MCP_CONNECTOR_PRESETS.map((preset) =>
          findMatchingPresetConnector(preset, props.connectors) ? null : (
            <ServiceCard
              key={preset.id}
              brand={preset.id}
              name={preset.name}
              description={messages(preset.description)}
              busy={busy}
              connecting={busy && props.signInService === preset.name}
              onConnect={() => props.onConnectPreset(preset)}
              label={<T context="verb">Connect</T>}
            />
          ),
        )}
      </div>
    </SettingsSection>
  );
}

function ServiceCard({
  brand,
  name,
  description,
  busy,
  connecting,
  onConnect,
  label,
}: {
  brand: "google" | McpConnectorPreset["id"];
  name: string;
  description: string;
  busy: boolean;
  connecting: boolean;
  onConnect: () => void;
  label: ReactNode;
}) {
  return (
    <div
      data-slot="settings-row"
      className="flex min-w-0 items-center gap-3 rounded-xl border border-border/60 bg-card/40 p-3"
    >
      <ConnectorLogo brand={brand} />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{name}</div>
        <div className="text-xs text-muted-foreground">{description}</div>
      </div>
      <Button size="xs" variant="outline" disabled={busy} onClick={onConnect}>
        {connecting ? <Spinner /> : null}
        {label}
        {brand !== "google" ? <span className="sr-only">{name}</span> : null}
      </Button>
    </div>
  );
}
