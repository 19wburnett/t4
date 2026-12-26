import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EmailChange, EmailConversationId } from "@t3tools/contracts/email";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { msg, T, useGT, Var } from "gt-react";
import { MailIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { type EmailAccount, emailAccountsAtom, emailEnvironment } from "~/state/email";
import { useEnvironments } from "~/state/environments";
import { useDebouncedValue } from "~/state/queries";
import { useAtomCommand } from "~/state/use-atom-command";
import { m } from "~/t4/messages";

import { useConnectorSignIn } from "../settings/useConnectorSignIn";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { EmailConversationView } from "./EmailConversationView";
import { EmailList, type EmailMailbox, type EmailMarks } from "./EmailList";
import { reportEmailFailure } from "./reportEmailFailure";

const MAILBOX_KEY = "t4:email-mailbox:v1";
const Mailbox = Schema.Literals(["primary", "inbox"]);
const SEARCH_DELAY_MS = 350;
const SEARCH_MAX_CHARS = 500;
const NO_MARKS: EmailMarks = new Map();

/** What takes a change back, for those that make an email leave the list. */
const TAKES_BACK: Partial<Record<EmailChange, EmailChange>> = {
  archive: "unarchive",
  trash: "untrash",
};

/** The owner's mail. On a phone the list and the email take turns. */
export function EmailPage() {
  const gt = useGT();
  const { accounts, machines, pending } = useAtomValue(emailAccountsAtom);
  const search = useSearch({ from: "/_chat/email" });
  const account = accounts.find(({ address }) => address === search.account) ?? accounts[0];
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="bg-background">
        <WorkspaceBreadcrumb ariaLabel={gt`Email`} className="overflow-hidden">
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate">
              <T context="page with someone's email">Email</T>
            </h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      {account !== undefined ? (
        <Mail key={account.address} account={account} accounts={accounts} openId={search.id} />
      ) : pending ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : (
        <NoAccount machines={machines} />
      )}
    </SidebarInset>
  );
}

function Mail(props: {
  readonly account: EmailAccount;
  readonly accounts: ReadonlyArray<EmailAccount>;
  readonly openId: EmailConversationId | undefined;
}) {
  const { account, openId = null } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const [mailbox, setMailbox] = useLocalStorage(MAILBOX_KEY, "primary", Mailbox);
  const [text, setText] = useState("");
  const query = useDebouncedValue(text.trim(), SEARCH_DELAY_MS);
  const [hidden, setHidden] = useState<EmailMarks>(NO_MARKS);
  const [seen, setSeen] = useState<EmailMarks>(NO_MARKS);
  const update = useAtomCommand(emailEnvironment.update, { reportFailure: false });

  const show = (id: EmailConversationId | null) =>
    void navigate({
      to: "/email",
      search: { account: account.address, ...(id === null ? {} : { id }) },
    });
  const without = (marks: EmailMarks, id: EmailConversationId): EmailMarks =>
    new Map([...marks].filter(([other]) => other !== id));

  /** `at` is when the newest message of the conversation came. */
  const change = async (id: EmailConversationId, at: string, next: EmailChange) => {
    const back = TAKES_BACK[next];
    if (back !== undefined) setHidden((marks) => new Map(marks).set(id, at));
    else if (next === "unread") setSeen((marks) => without(marks, id));
    else setHidden((marks) => without(marks, id));
    // Reading on would mark it as read again.
    if ((back !== undefined || next === "unread") && id === openId) show(null);
    const changed = await update({
      environmentId: account.environmentId,
      input: { connectorId: account.connectorId, conversationId: id, change: next },
    });
    if (changed._tag === "Failure") {
      if (back !== undefined) setHidden((marks) => without(marks, id));
      reportEmailFailure(m(msg("Could not change this email")), changed);
      return;
    }
    if (back !== undefined) {
      const notice = toastManager.add({
        type: "success",
        title: next === "archive" ? m(msg("Email archived")) : m(msg("Email moved to the trash")),
        actionProps: {
          children: m(msg("Undo")),
          onClick: () => {
            toastManager.close(notice);
            void change(id, at, back);
          },
        },
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1">
      <section
        className={cn(
          "flex min-h-0 w-full flex-col gap-3 px-4 pt-3",
          openId === null
            ? "lg:w-96 lg:shrink-0 lg:border-r lg:border-border/60"
            : "hidden border-r border-border/60 lg:flex lg:w-96 lg:shrink-0",
        )}
      >
        {props.accounts.length > 1 ? (
          <Select
            value={account.address}
            onValueChange={(address) => {
              if (address !== null) void navigate({ to: "/email", search: { account: address } });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Email account`}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {props.accounts.map(({ address }) => (
                <SelectItem key={address} value={address}>
                  {address}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={text}
            maxLength={SEARCH_MAX_CHARS}
            onChange={(event) => setText(event.currentTarget.value)}
            placeholder={gt`Search all mail`}
            aria-label={gt`Search all mail`}
          />
        </InputGroup>
        {query === "" ? (
          <ToggleGroup
            aria-label={gt`Which emails to show`}
            value={[mailbox]}
            onValueChange={([next]) => {
              if (next !== undefined) setMailbox(next as EmailMailbox);
            }}
          >
            <ToggleGroupItem value="primary">
              <T context="email filter: personal and important mail, as Gmail sorts it">Primary</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="inbox">
              <T context="email filter: the whole inbox">Everything</T>
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto pb-8">
          <EmailList
            key={`${mailbox}:${query}`}
            account={account}
            mailbox={mailbox}
            query={query}
            openId={openId}
            hidden={query === "" ? hidden : NO_MARKS}
            seen={seen}
            onOpen={({ id, at, unread }) => {
              show(id);
              if (!unread) return;
              setSeen((marks) => new Map(marks).set(id, at));
              void update({
                environmentId: account.environmentId,
                input: { connectorId: account.connectorId, conversationId: id, change: "read" },
              });
            }}
            empty={
              query !== "" ? (
                <p className="px-2 py-4 text-sm text-muted-foreground">
                  <T>
                    Nothing matches “<Var>{query}</Var>”.
                  </T>
                </p>
              ) : mailbox === "primary" ? (
                <Notice
                  title={<T>Nothing in Primary</T>}
                  detail={<T>The rest of your inbox is under Everything.</T>}
                />
              ) : (
                <Notice
                  title={<T>Your inbox is empty</T>}
                  detail={<T>New email shows up here within a minute.</T>}
                />
              )
            }
          />
        </div>
      </section>
      <section
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col",
          openId === null ? "hidden lg:flex" : "flex",
        )}
      >
        {openId === null ? (
          <Notice
            title={<T>Choose an email</T>}
            detail={
              <T>Read it here, then start a chat about it or give it to someone on your team.</T>
            }
          />
        ) : (
          <EmailConversationView
            key={openId}
            account={account}
            conversationId={openId}
            onBack={() => show(null)}
            onChange={(id, at, next) => void change(id, at, next)}
          />
        )}
      </section>
    </div>
  );
}

function Notice(props: { readonly title: ReactNode; readonly detail: ReactNode }) {
  return (
    <Empty size="compact">
      <EmptyMedia variant="icon">
        <MailIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.detail}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function NoAccount(props: { readonly machines: ReadonlyArray<EnvironmentId> }) {
  const { environments } = useEnvironments();
  const machines = environments.filter(({ environmentId }) =>
    props.machines.includes(environmentId),
  );
  return (
    <Empty>
      <EmptyMedia variant="icon">
        <MailIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>Your email, in T4</T>
        </EmptyTitle>
        <EmptyDescription>
          {machines.length === 0 ? (
            <T>Connect to a machine running this version of T4 or newer to see your email.</T>
          ) : (
            <T>Connect Google once. You read your mail here, and nothing goes out without you.</T>
          )}
        </EmptyDescription>
      </EmptyHeader>
      <div className="flex flex-col items-center gap-2">
        {machines.map(({ environmentId, label }) => (
          <ConnectGoogle
            key={environmentId}
            environmentId={environmentId}
            machine={machines.length > 1 ? label : null}
          />
        ))}
      </div>
    </Empty>
  );
}

function ConnectGoogle(props: {
  readonly environmentId: EnvironmentId;
  readonly machine: string | null;
}) {
  const signIn = useConnectorSignIn(props.environmentId);
  if (signIn.status === "waiting") {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        <T>Finish signing in to Google in the tab that opened.</T>
        <Button size="xs" variant="ghost-muted" onClick={signIn.cancel}>
          <T>Cancel</T>
        </Button>
      </p>
    );
  }
  return (
    <Button
      size="sm"
      disabled={signIn.status === "starting"}
      onClick={() =>
        void signIn.start("google").then((failure) => {
          if (failure === null) return;
          toastManager.add({
            type: "error",
            title: m(msg("Google not connected")),
            description: failure,
          });
        })
      }
    >
      {props.machine === null ? (
        <T>Connect Google</T>
      ) : (
        <T>
          Connect Google on <Var>{props.machine}</Var>
        </T>
      )}
    </Button>
  );
}
