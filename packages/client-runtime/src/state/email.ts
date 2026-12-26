import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ConnectorId } from "@t3tools/contracts/connectors";
import type { EmailConversationInput, EmailUpdateInput } from "@t3tools/contracts/email";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

interface Target<Input> {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}

/** Mail stays in memory only: nothing here is kept between visits. */
export function createEmailEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  /** Counts the changes made to an account here, which every open list of it follows. */
  const changesAtom = Atom.family((key: string) =>
    Atom.make(0).pipe(Atom.withLabel(`email-changes:${key}`)),
  );
  const changesOf = ({ environmentId, input }: Target<{ readonly connectorId: ConnectorId }>) =>
    changesAtom(JSON.stringify([environmentId, input.connectorId]));

  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:email:list",
    tag: WS_METHODS.emailList,
    staleTimeMs: 15_000,
    refreshIntervalMs: 60_000,
    refreshTrigger: changesOf,
  });
  const conversation = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:email:conversation",
    tag: WS_METHODS.emailRead,
    // Opened from a list that may know of a newer message.
    staleTimeMs: 0,
    refreshIntervalMs: 60_000,
  });

  const refreshLists = (
    target: Target<EmailConversationInput>,
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => registry.update(changesOf(target), (changes) => changes + 1));
  const refreshConversation = (
    { environmentId, input: { connectorId, conversationId } }: Target<EmailConversationInput>,
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() =>
      registry.refresh(conversation({ environmentId, input: { connectorId, conversationId } })),
    );

  // In the order they were made: an undo must not overtake what it takes back.
  const perConversation = {
    mode: "serial" as const,
    key: ({ environmentId, input }: Target<EmailConversationInput>) =>
      JSON.stringify([environmentId, input.connectorId, input.conversationId]),
  };

  return {
    list,
    conversation,
    openAttachment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:email:open-attachment",
      tag: WS_METHODS.emailOpenAttachment,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:email:update",
      tag: WS_METHODS.emailUpdate,
      concurrency: perConversation,
      onSuccess: (target: Target<EmailUpdateInput>, registry) =>
        refreshLists(target, registry).pipe(
          Effect.andThen(
            target.input.change === "read" || target.input.change === "unread"
              ? Effect.void
              : refreshConversation(target, registry),
          ),
        ),
    }),
    reply: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:email:reply",
      tag: WS_METHODS.emailReply,
      concurrency: perConversation,
      // Also after a failure: the conversation is where the owner sees whether it went out.
      onSettled: (target, registry) =>
        refreshLists(target, registry).pipe(Effect.andThen(refreshConversation(target, registry))),
    }),
  };
}
