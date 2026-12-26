import { createEmailEnvironmentAtoms } from "@t3tools/client-runtime/state/email";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ConnectorId } from "@t3tools/contracts/connectors";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { connectorEnvironment } from "./connectors";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession, sessionHasScope } from "./session";

export const emailEnvironment = createEmailEnvironmentAtoms(connectionAtomRuntime);

/** A mailbox, and the machine whose sign-in reaches it. */
export interface EmailAccount {
  readonly environmentId: EnvironmentId;
  readonly connectorId: ConnectorId;
  readonly address: string;
}

interface EmailAccounts {
  readonly accounts: ReadonlyArray<EmailAccount>;
  /** Machines that could show mail to whoever is here, once Google is connected there. */
  readonly machines: ReadonlyArray<EnvironmentId>;
  /** A machine has not said yet what it is connected to. */
  readonly pending: boolean;
}

export const emailAccountsAtom = Atom.make((get): EmailAccounts => {
  const machines: Array<EnvironmentId> = [];
  // The same mailbox can be connected on two machines. One that works goes first.
  const accounts = new Map<string, EmailAccount & { readonly works: boolean }>();
  let pending = false;
  for (const [environmentId, { environment }] of get(environmentServerConfigsAtom)) {
    if (environment.capabilities.email !== true) continue;
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthSettingsWriteScope)) continue;
    machines.push(environmentId);
    const listed = get(connectorEnvironment.list({ environmentId, input: {} }));
    if (AsyncResult.isInitial(listed)) pending = true;
    for (const { id, source, health } of AsyncResult.getOrElse(listed, () => null)?.connectors ??
      []) {
      if (source._tag !== "google") continue;
      const works = health._tag === "ok";
      const key = source.email.toLowerCase();
      if (accounts.has(key) && (accounts.get(key)!.works || !works)) continue;
      accounts.set(key, { environmentId, connectorId: id, address: source.email, works });
    }
  }
  return {
    accounts: [...accounts.values()].map(({ environmentId, connectorId, address }) => ({
      environmentId,
      connectorId,
      address,
    })),
    machines,
    pending,
  };
}).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("web-email-accounts"));

export const emailMachinesAtom = Atom.map(emailAccountsAtom, ({ machines }) => machines).pipe(
  Atom.withLabel("web-email-machines"),
);
