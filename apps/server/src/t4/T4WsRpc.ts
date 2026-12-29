import type { ArtifactId, ArtifactKeepInput } from "@t3tools/contracts/artifacts";
import * as AgentBridgeHub from "@t3tools/provider-agent-bridge/server/AgentBridgeHub";
import { CompanyBrainError, type CompanyBrainRecordInput } from "@t3tools/contracts/companyBrain";
import { DecisionQueueError } from "@t3tools/contracts/decisionQueue";
import { MuseBridgeError } from "@t3tools/contracts/muse";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { WebsiteAccessRpcError } from "@t3tools/contracts/websiteAccess";
import { TEAM_COLLECTION } from "@t3tools/shared/companyTeam";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as RpcGroup from "effect/rpc/RpcGroup";

import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as BrowserCredentials from "../browserCredentials/BrowserCredentials.ts";
import * as CompanyBrain from "../companyBrain/CompanyBrain.ts";
import * as CompanyBrainSource from "../companyBrain/CompanyBrainSource.ts";
import * as CompanyChannels from "../companyChannels/CompanyChannels.ts";
import * as Connectors from "../connectors/Connectors.ts";
import * as MuseBridge from "../muse/MuseBridge.ts";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { threadWorkspaceRoot } from "../project/threadWorkspaceRoot.ts";
import * as AgentRequests from "./AgentRequests.ts";
import * as ArtifactShares from "./artifacts/ArtifactShares.ts";
import * as ArtifactStore from "./artifacts/ArtifactStore.ts";
import { makeCompanyMemberFence } from "./companyMemberFence.ts";
import * as ConnectorGuard from "./connectors/ConnectorGuard.ts";
import * as Email from "./email/Email.ts";
import * as MuseReviews from "./MuseReviews.ts";
import * as PolicyKernelService from "./policy/PolicyKernelService.ts";
import * as Team from "./team/Team.ts";
import * as MultiplayerThreadsService from "./team/MultiplayerThreadsService.ts";
import * as TeamMeshService from "./team/TeamMeshService.ts";
import * as WebsiteAccessService from "./websiteAccess/WebsiteAccessService.ts";

/** Every WebSocket call T4 adds. `ws.ts` leaves these out of upstream's groups. */
export const T4_WS_RPC_TAGS = [
  WS_METHODS.browserCredentialsList,
  WS_METHODS.browserCredentialsImport,
  WS_METHODS.browserCredentialsSync,
  WS_METHODS.browserCredentialsUnlockBitwarden,
  WS_METHODS.browserCredentialsLockBitwarden,
  WS_METHODS.browserCredentialsRemove,
  WS_METHODS.companyChannelsListAccounts,
  WS_METHODS.companyChannelsSaveAccount,
  WS_METHODS.companyChannelsRemoveAccount,
  WS_METHODS.companyChannelsMicrosoftSignInStart,
  WS_METHODS.companyChannelsMicrosoftSignInWait,
  WS_METHODS.companyChannelsMicrosoftSignInCancel,
  WS_METHODS.companyChannelsListInbox,
  WS_METHODS.companyChannelsReadMessage,
  WS_METHODS.companyChannelsListOutbox,
  WS_METHODS.companyChannelsSaveDraft,
  WS_METHODS.companyChannelsDiscardDraft,
  WS_METHODS.companyChannelsSend,
  WS_METHODS.connectorsList,
  WS_METHODS.connectorsSave,
  WS_METHODS.connectorsRemove,
  WS_METHODS.connectorsRefresh,
  WS_METHODS.connectorsGoogleSignInStart,
  WS_METHODS.connectorsOAuthSignInStart,
  WS_METHODS.connectorsSignInWait,
  WS_METHODS.museList,
  WS_METHODS.museCreateThread,
  WS_METHODS.museThread,
  WS_METHODS.museSend,
  WS_METHODS.museCompanyGet,
  WS_METHODS.museCompanyChange,
  WS_METHODS.museBridgeTokenStatus,
  WS_METHODS.museBridgeTokenIssue,
  WS_METHODS.museBridgeTokenRevoke,
  WS_METHODS.companyBrainListCollections,
  WS_METHODS.companyBrainListRecords,
  WS_METHODS.companyBrainReadRecord,
  WS_METHODS.companyBrainSaveRecord,
  WS_METHODS.companyBrainDeleteRecord,
  WS_METHODS.companyBrainSaveCollection,
  WS_METHODS.companyBrainSourceStatus,
  WS_METHODS.companyBrainConnect,
  WS_METHODS.companyBrainSync,
  WS_METHODS.companyBrainDisconnect,
  WS_METHODS.emailList,
  WS_METHODS.emailRead,
  WS_METHODS.emailOpenAttachment,
  WS_METHODS.emailUpdate,
  WS_METHODS.emailReply,
  WS_METHODS.teamBoard,
  WS_METHODS.teamHire,
  WS_METHODS.teamDesign,
  WS_METHODS.teamOpenChat,
  WS_METHODS.teamUpdate,
  WS_METHODS.teamReadState,
  WS_METHODS.teamWriteState,
  WS_METHODS.teamAddDuty,
  WS_METHODS.teamSetPaused,
  WS_METHODS.teamLetGo,
  WS_METHODS.artifactsList,
  WS_METHODS.artifactsGet,
  WS_METHODS.artifactsChanges,
  WS_METHODS.artifactsSave,
  WS_METHODS.artifactsRestore,
  WS_METHODS.artifactsRename,
  WS_METHODS.artifactsKeep,
  WS_METHODS.artifactsRemove,
  WS_METHODS.artifactsShare,
  WS_METHODS.artifactsShareLink,
  WS_METHODS.artifactsUnshare,
  WS_METHODS.decisionQueueList,
  WS_METHODS.decisionQueueResolve,
  WS_METHODS.decisionQueueListPolicies,
  WS_METHODS.decisionQueueSetPolicy,
  WS_METHODS.decisionQueueRevokePolicy,
  WS_METHODS.websiteAccessListGrants,
  WS_METHODS.websiteAccessAddGrant,
  WS_METHODS.websiteAccessUpdateGrant,
  WS_METHODS.websiteAccessPauseGrant,
  WS_METHODS.websiteAccessResumeGrant,
  WS_METHODS.websiteAccessEnterHumanSignIn,
  WS_METHODS.websiteAccessExitHumanSignIn,
  WS_METHODS.websiteAccessRevokeGrant,
  WS_METHODS.websiteAccessListRecipes,
  WS_METHODS.teamJoinLinksList,
  WS_METHODS.teamJoinLinksCreate,
  WS_METHODS.teamJoinLinksRevoke,
  WS_METHODS.teamJoinRequestsList,
  WS_METHODS.teamJoinRequestsResolve,
  WS_METHODS.teamMachineAccessList,
  WS_METHODS.teamMachineAccessSet,
  WS_METHODS.teamMachineAccessDelete,
  WS_METHODS.teamMeshMachines,
  WS_METHODS.teamMeshBrokerMachine,
  WS_METHODS.teamMeshProxyTicket,
  WS_METHODS.teamMeshCreateOnboardToken,
  WS_METHODS.teamThreadSharingGet,
  WS_METHODS.teamThreadSharingSet,
  WS_METHODS.teamPresenceUpdate,
  WS_METHODS.teamPresenceSubscribe,
  WS_METHODS.teamThreadNotesList,
  WS_METHODS.teamThreadNotesAdd,
  WS_METHODS.teamThreadSendToTeammate,
  WS_METHODS.teamThreadInboxList,
  WS_METHODS.teamThreadInboxResolve,
  WS_METHODS.teamMemberProvidersList,
  WS_METHODS.teamMemberProvidersSave,
  WS_METHODS.teamMemberProvidersRemove,
] as const;

type T4WsRpcTag = (typeof T4_WS_RPC_TAGS)[number];
const serverRpcs = Array.from(
  WsRpcGroup.middleware(RpcInstrumentation.RpcInstrumentation).requests.values(),
);
type ServerRpc = (typeof serverRpcs)[number];
const tagSet = new Set<string>(T4_WS_RPC_TAGS);
const T4WsRpcGroup = RpcGroup.make(
  ...serverRpcs.filter((rpc): rpc is Extract<ServerRpc, { readonly _tag: T4WsRpcTag }> =>
    tagSet.has(rpc._tag),
  ),
);

const toMuseBridgeError = (error: MuseBridge.MuseQueueError) =>
  new MuseBridgeError({ message: error.message });

const toDecisionQueueError = (error: PolicyKernelService.PolicyKernelError) => {
  switch (error._tag) {
    case "PolicyValidationError":
    case "DecisionPayloadHashMismatchError":
      return new DecisionQueueError({ reason: "validation", message: error.message });
    case "PolicyNotFoundError":
    case "DecisionNotFoundError":
      return new DecisionQueueError({ reason: "not_found", message: error.message });
    case "DecisionNotPendingError":
    case "DecisionNotApprovedError":
    case "DecisionAlreadyExecutedError":
      return new DecisionQueueError({ reason: "conflict", message: error.message });
    case "PolicyBlockedError":
      return new DecisionQueueError({ reason: "blocked", message: error.message });
    case "DecisionQueueStorageError":
    case "DecisionQueueDecodeError":
      return new DecisionQueueError({ reason: "storage", message: error.message });
  }
};

const toWebsiteAccessRpcError = (error: WebsiteAccessService.WebsiteAccessError) =>
  new WebsiteAccessRpcError({ reason: error.reason, message: error.message });

/** Handlers for one connection. */
export const layer = (options: {
  readonly session: EnvironmentAuth.AuthenticatedSession;
  readonly museCompanies: AgentBridgeHub.CompanyAccess | undefined;
}) =>
  T4WsRpcGroup.toLayer(
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const teamMesh = yield* TeamMeshService.TeamMeshService;
      const multiplayerThreads = yield* MultiplayerThreadsService.MultiplayerThreadsService;
      const member = makeCompanyMemberFence(
        options.session,
        threads.getThreadShell,
        multiplayerThreads.canMemberCollaborate,
      );
      const artifacts = yield* ArtifactStore.ArtifactStore;
      const artifactShares = yield* ArtifactShares.ArtifactShares;
      /** An artifact belongs to whoever started the thread that made it. */
      const changeArtifact = <A, E, R>(id: ArtifactId, change: Effect.Effect<A, E, R>) =>
        artifacts.get(id).pipe(
          Effect.tap(({ threadId }) =>
            threadId === null
              ? member.assertNotFenced("change this artifact")
              : member.assertMayChange([threadId]),
          ),
          Effect.andThen(change),
        );
      const keepArtifact = Effect.fn("T4WsRpc.keepArtifact")(function* ({
        threadId,
        path,
      }: ArtifactKeepInput) {
        yield* member.assertMayChange([threadId]);
        const thread = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        const { artifact } = yield* artifacts.publishFile({
          path,
          root: yield* threadWorkspaceRoot(threadId),
          confined: false,
          threadId,
          projectId: thread?.projectId ?? null,
          author: "user",
        });
        return artifact;
      });
      const browserCredentials = yield* BrowserCredentials.BrowserCredentials;
      const companyChannels = yield* CompanyChannels.CompanyChannels;
      const connectors = yield* Connectors.Connectors;
      const connectorGuard = yield* ConnectorGuard.ConnectorGuard;
      const museReviews = yield* MuseReviews.MuseReviews;
      const agentRequests = yield* AgentRequests.AgentRequests;
      const policyKernel = yield* PolicyKernelService.PolicyKernelService;
      const websiteAccess = yield* WebsiteAccessService.WebsiteAccessService;
      const museBridge = yield* MuseBridge.MuseBridge;
      const companyBrain = yield* CompanyBrain.CompanyBrain;
      const companyBrainSource = yield* CompanyBrainSource.CompanyBrainSource;
      const email = yield* Email.Email;
      const ownersMail = <A, E, R>(use: Effect.Effect<A, E, R>) =>
        member.assertOwner("open their email").pipe(Effect.andThen(use));
      const team = yield* Team.Team;
      /** Employees work as the owner, as routines do. */
      const manageTeam = <A, E, R>(change: Effect.Effect<A, E, R>) =>
        member.assertNotFenced("manage the team").pipe(Effect.andThen(change));
      /** Someone whose file alone was deleted would keep working, with nobody on the team. */
      const deleteEmployee = ({ projectId, recordId }: CompanyBrainRecordInput) =>
        manageTeam(team.letGo({ projectId, employeeId: recordId })).pipe(
          Effect.catchTags({
            TeamError: ({ reason, message }) =>
              Effect.fail(
                new CompanyBrainError({
                  reason: reason === "unknown_employee" ? "unknown_record" : "storage",
                  message,
                }),
              ),
          }),
          Effect.as(true),
        );
      return T4WsRpcGroup.of({
        [WS_METHODS.browserCredentialsList]: () => browserCredentials.list,
        [WS_METHODS.browserCredentialsImport]: (input) => browserCredentials.import(input),
        [WS_METHODS.browserCredentialsSync]: (input) => browserCredentials.sync(input),
        [WS_METHODS.browserCredentialsUnlockBitwarden]: (input) =>
          browserCredentials.unlockBitwarden(input),
        [WS_METHODS.browserCredentialsLockBitwarden]: () => browserCredentials.lockBitwarden,
        [WS_METHODS.browserCredentialsRemove]: (input) => browserCredentials.remove(input),
        [WS_METHODS.companyChannelsListAccounts]: ({ projectId }) =>
          companyChannels.listAccounts(projectId).pipe(Effect.map((accounts) => ({ accounts }))),
        [WS_METHODS.companyChannelsSaveAccount]: (input) => companyChannels.saveAccount(input),
        [WS_METHODS.companyChannelsRemoveAccount]: (input) =>
          companyChannels.removeAccount(input).pipe(Effect.map((removed) => ({ removed }))),
        [WS_METHODS.companyChannelsMicrosoftSignInStart]: (input) =>
          companyChannels.microsoftSignInStart(input),
        [WS_METHODS.companyChannelsMicrosoftSignInWait]: ({ projectId }) =>
          companyChannels.microsoftSignInWait(projectId),
        [WS_METHODS.companyChannelsMicrosoftSignInCancel]: ({ projectId }) =>
          companyChannels.microsoftSignInCancel(projectId),
        [WS_METHODS.companyChannelsListInbox]: (input) => companyChannels.listInbox(input),
        [WS_METHODS.companyChannelsReadMessage]: (input) => companyChannels.readMessage(input),
        [WS_METHODS.companyChannelsListOutbox]: ({ projectId }) =>
          companyChannels.listOutbox(projectId),
        [WS_METHODS.companyChannelsSaveDraft]: (input) => companyChannels.saveDraft(input),
        [WS_METHODS.companyChannelsDiscardDraft]: (input) =>
          companyChannels.discardDraft(input).pipe(Effect.map((discarded) => ({ discarded }))),
        [WS_METHODS.companyChannelsSend]: (input) => companyChannels.send(input),
        [WS_METHODS.connectorsList]: () =>
          connectors.list.pipe(Effect.map((list) => ({ connectors: list }))),
        [WS_METHODS.connectorsSave]: (input) => connectors.save(input),
        [WS_METHODS.connectorsRemove]: ({ connectorId }) =>
          connectors.remove(connectorId).pipe(Effect.map((removed) => ({ removed }))),
        [WS_METHODS.connectorsRefresh]: ({ connectorId }) => connectors.refresh(connectorId),
        [WS_METHODS.connectorsGoogleSignInStart]: ({ httpBaseUrl }) =>
          connectors.googleSignInStart(httpBaseUrl),
        [WS_METHODS.connectorsOAuthSignInStart]: (input) => connectors.oauthSignInStart(input),
        [WS_METHODS.connectorsSignInWait]: ({ state }) => connectors.signInWait(state),
        [WS_METHODS.museList]: () => museBridge.list.pipe(Effect.mapError(toMuseBridgeError)),
        [WS_METHODS.museCreateThread]: (input) =>
          museBridge.createThread(input).pipe(Effect.mapError(toMuseBridgeError)),
        [WS_METHODS.museThread]: ({ threadId }) =>
          museBridge.thread(threadId).pipe(Effect.mapError(toMuseBridgeError)),
        [WS_METHODS.museSend]: (input) =>
          museBridge.send(input).pipe(Effect.mapError(toMuseBridgeError)),
        [WS_METHODS.museCompanyGet]: ({ projectId }) =>
          member.memberId === undefined && options.museCompanies
            ? options.museCompanies.get(projectId)
            : Effect.succeed(null),
        [WS_METHODS.museCompanyChange]: (input) =>
          member.memberId === undefined && options.museCompanies
            ? options.museCompanies.change(input)
            : Effect.fail(
                new MuseBridgeError({
                  message: "Only the owner of a connected Muse account can change access.",
                }),
              ),
        [WS_METHODS.museBridgeTokenStatus]: () =>
          museBridge.tokenStatus.pipe(Effect.mapError(toMuseBridgeError)),
        [WS_METHODS.museBridgeTokenIssue]: () =>
          museBridge.issueToken.pipe(Effect.mapError(toMuseBridgeError)),
        [WS_METHODS.museBridgeTokenRevoke]: () =>
          museBridge.revokeToken.pipe(Effect.mapError(toMuseBridgeError)),
        [WS_METHODS.companyBrainListCollections]: ({ projectId }) =>
          companyBrain.listCollections(projectId),
        [WS_METHODS.companyBrainListRecords]: (input) => companyBrain.listRecords(input),
        [WS_METHODS.companyBrainReadRecord]: (input) => companyBrain.readRecord(input),
        [WS_METHODS.companyBrainSaveRecord]: (input) =>
          input.collection === TEAM_COLLECTION
            ? manageTeam(companyBrain.saveRecord(input))
            : companyBrain.saveRecord(input),
        [WS_METHODS.companyBrainDeleteRecord]: (input) =>
          (input.collection === TEAM_COLLECTION
            ? deleteEmployee(input)
            : companyBrain.deleteRecord(input)
          ).pipe(Effect.map((deleted) => ({ deleted }))),
        [WS_METHODS.companyBrainSaveCollection]: (input) => companyBrain.saveCollection(input),
        [WS_METHODS.companyBrainSourceStatus]: ({ projectId }) =>
          companyBrainSource.status(projectId),
        [WS_METHODS.companyBrainConnect]: (input) => companyBrainSource.connect(input),
        [WS_METHODS.companyBrainSync]: ({ projectId }) => companyBrainSource.sync(projectId),
        [WS_METHODS.companyBrainDisconnect]: ({ projectId }) =>
          companyBrainSource.disconnect(projectId),
        [WS_METHODS.emailList]: (input) => ownersMail(email.list(input)),
        [WS_METHODS.emailRead]: (input) => ownersMail(email.read(input)),
        [WS_METHODS.emailOpenAttachment]: (input) => ownersMail(email.openAttachment(input)),
        [WS_METHODS.emailUpdate]: (input) => ownersMail(email.update(input)).pipe(Effect.as({})),
        // Closing the app right after Send must not leave open whether the answer went out.
        [WS_METHODS.emailReply]: (input) =>
          ownersMail(email.reply(input)).pipe(Effect.uninterruptible),
        [WS_METHODS.teamBoard]: ({ projectId }) => manageTeam(team.board(projectId)),
        [WS_METHODS.teamHire]: (input) => manageTeam(team.hire(input)),
        [WS_METHODS.teamDesign]: (input) => manageTeam(team.design(input)),
        [WS_METHODS.teamOpenChat]: (input) => manageTeam(team.openChat(input)),
        [WS_METHODS.teamUpdate]: (input) => manageTeam(team.update(input)),
        [WS_METHODS.teamReadState]: (input) => team.readState(input),
        [WS_METHODS.teamWriteState]: (input) => manageTeam(team.writeState(input)),
        [WS_METHODS.teamAddDuty]: (input) => manageTeam(team.addDuty(input).pipe(Effect.as({}))),
        [WS_METHODS.teamSetPaused]: (input) =>
          manageTeam(team.setPaused(input).pipe(Effect.as({}))),
        [WS_METHODS.teamLetGo]: (input) => manageTeam(team.letGo(input).pipe(Effect.as({}))),
        [WS_METHODS.artifactsList]: (input) => artifacts.list(input),
        [WS_METHODS.artifactsGet]: ({ artifactId }) => artifacts.get(artifactId),
        [WS_METHODS.artifactsChanges]: () => artifacts.changes,
        [WS_METHODS.artifactsSave]: (input) =>
          changeArtifact(input.artifactId, artifacts.save(input)),
        [WS_METHODS.artifactsRestore]: (input) =>
          changeArtifact(input.artifactId, artifacts.restore(input)),
        [WS_METHODS.artifactsRename]: (input) =>
          changeArtifact(input.artifactId, artifacts.rename(input)),
        [WS_METHODS.artifactsRemove]: ({ artifactId }) =>
          changeArtifact(artifactId, artifacts.remove(artifactId)).pipe(
            Effect.map((removed) => ({ removed })),
          ),
        [WS_METHODS.artifactsKeep]: keepArtifact,
        [WS_METHODS.artifactsShare]: ({ artifactId }) =>
          changeArtifact(artifactId, artifactShares.share(artifactId)),
        [WS_METHODS.artifactsShareLink]: ({ artifactId }) =>
          changeArtifact(artifactId, artifactShares.link(artifactId)),
        [WS_METHODS.artifactsUnshare]: ({ artifactId }) =>
          changeArtifact(artifactId, artifactShares.unshare(artifactId)),
        [WS_METHODS.decisionQueueList]: ({ decisionId, ...input }) =>
          (decisionId === undefined
            ? policyKernel.listDecisions({ ...input, viewerRole: "owner" })
            : policyKernel
                .getDecision({ decisionId, viewerRole: "owner" })
                .pipe(Effect.map(Option.toArray))
          ).pipe(
            Effect.map((decisions) => ({ decisions: decisions.map(ConnectorGuard.shownToOwner) })),
            Effect.mapError(toDecisionQueueError),
          ),
        [WS_METHODS.decisionQueueResolve]: (input) =>
          policyKernel.resolveDecision({ ...input, decidedBy: "owner" }).pipe(
            Effect.mapError(toDecisionQueueError),
            Effect.flatMap((decision) =>
              ConnectorGuard.holdsCall(decision)
                ? connectorGuard.settle(decision)
                : MuseReviews.holdsAnswer(decision)
                  ? museReviews.settle(decision)
                  : agentRequests.settle(decision),
            ),
            Effect.map(ConnectorGuard.shownToOwner),
            // Closing the app right after approving must not leave the request approved and not done.
            Effect.uninterruptible,
          ),
        [WS_METHODS.decisionQueueListPolicies]: () =>
          policyKernel.listPolicies().pipe(
            Effect.map((policies) => ({ policies })),
            Effect.mapError(toDecisionQueueError),
          ),
        [WS_METHODS.decisionQueueSetPolicy]: (input) =>
          policyKernel.setPolicy(input).pipe(Effect.mapError(toDecisionQueueError)),
        [WS_METHODS.decisionQueueRevokePolicy]: (input) =>
          policyKernel.revokePolicy(input).pipe(Effect.mapError(toDecisionQueueError)),
        [WS_METHODS.websiteAccessListGrants]: () =>
          websiteAccess.listAllGrants.pipe(
            Effect.map((grants) => ({ grants })),
            Effect.mapError(toWebsiteAccessRpcError),
          ),
        [WS_METHODS.websiteAccessAddGrant]: (input) =>
          websiteAccess.addGrant(input).pipe(Effect.mapError(toWebsiteAccessRpcError)),
        [WS_METHODS.websiteAccessUpdateGrant]: (input) =>
          websiteAccess.updateGrant(input).pipe(Effect.mapError(toWebsiteAccessRpcError)),
        [WS_METHODS.websiteAccessPauseGrant]: ({ grantId }) =>
          websiteAccess.pauseGrant(grantId).pipe(Effect.mapError(toWebsiteAccessRpcError)),
        [WS_METHODS.websiteAccessResumeGrant]: ({ grantId }) =>
          websiteAccess.resumeGrant(grantId).pipe(Effect.mapError(toWebsiteAccessRpcError)),
        [WS_METHODS.websiteAccessEnterHumanSignIn]: ({ grantId }) =>
          websiteAccess.enterHumanSignIn(grantId).pipe(Effect.mapError(toWebsiteAccessRpcError)),
        [WS_METHODS.websiteAccessExitHumanSignIn]: ({ grantId }) =>
          websiteAccess.exitHumanSignIn(grantId).pipe(Effect.mapError(toWebsiteAccessRpcError)),
        [WS_METHODS.websiteAccessRevokeGrant]: ({ grantId }) =>
          websiteAccess.revokeGrant(grantId).pipe(Effect.mapError(toWebsiteAccessRpcError)),
        [WS_METHODS.websiteAccessListRecipes]: ({ grantId }) =>
          websiteAccess.listAllRecipes(grantId).pipe(
            Effect.map((recipes) => ({ recipes })),
            Effect.mapError(toWebsiteAccessRpcError),
          ),
        [WS_METHODS.teamJoinLinksList]: ({ companyProjectId }) =>
          teamMesh.listJoinLinks(companyProjectId).pipe(Effect.map((links) => ({ links }))),
        [WS_METHODS.teamJoinLinksCreate]: (input) => teamMesh.createJoinLink(input),
        [WS_METHODS.teamJoinLinksRevoke]: ({ linkId }) =>
          teamMesh.revokeJoinLink(linkId).pipe(Effect.map((revoked) => ({ revoked }))),
        [WS_METHODS.teamJoinRequestsList]: ({ companyProjectId }) =>
          teamMesh
            .listJoinRequests(companyProjectId)
            .pipe(Effect.map((requests) => ({ requests }))),
        [WS_METHODS.teamJoinRequestsResolve]: (input) =>
          teamMesh.resolveJoinRequest(options.session, input),
        [WS_METHODS.teamMachineAccessList]: ({ companyProjectId, environmentId }) =>
          teamMesh
            .listMachineAccess(companyProjectId, environmentId)
            .pipe(Effect.map((grants) => ({ grants }))),
        [WS_METHODS.teamMachineAccessSet]: (input) => teamMesh.setMachineAccess(input),
        [WS_METHODS.teamMachineAccessDelete]: (input) =>
          teamMesh.deleteMachineAccess(input).pipe(Effect.map((removed) => ({ removed }))),
        [WS_METHODS.teamMeshMachines]: ({ companyProjectId }) =>
          teamMesh
            .listMeshMachines(options.session, companyProjectId)
            .pipe(Effect.map((machines) => ({ machines }))),
        [WS_METHODS.teamMeshBrokerMachine]: (input) =>
          teamMesh.brokerMachineAccess(options.session, input),
        [WS_METHODS.teamMeshProxyTicket]: () => teamMesh.issueProxyTicket(options.session),
        [WS_METHODS.teamMeshCreateOnboardToken]: (input) =>
          teamMesh.createOnboardToken(options.session, input),
        [WS_METHODS.teamThreadSharingGet]: ({ threadId }) =>
          multiplayerThreads.getSharing(threadId),
        [WS_METHODS.teamThreadSharingSet]: (input) =>
          member
            .assertMayChange([input.threadId])
            .pipe(Effect.andThen(multiplayerThreads.setSharing(input))),
        [WS_METHODS.teamPresenceUpdate]: (input) =>
          multiplayerThreads
            .updatePresence(options.session, input)
            .pipe(Effect.as({ ok: true as const })),
        [WS_METHODS.teamPresenceSubscribe]: () => multiplayerThreads.subscribePresence,
        [WS_METHODS.teamThreadNotesList]: ({ threadId }) =>
          multiplayerThreads.listNotes(threadId).pipe(Effect.map((notes) => ({ notes }))),
        [WS_METHODS.teamThreadNotesAdd]: (input) =>
          multiplayerThreads.addNote(options.session, input),
        [WS_METHODS.teamThreadSendToTeammate]: (input) =>
          threads.getThreadShell(input.threadId).pipe(
            Effect.orElseSucceed(() => null),
            Effect.flatMap((shell) =>
              multiplayerThreads.sendToTeammate(
                options.session,
                input,
                shell?.title ?? "Untitled thread",
              ),
            ),
          ),
        [WS_METHODS.teamThreadInboxList]: () =>
          multiplayerThreads.listInbox(options.session).pipe(Effect.map((items) => ({ items }))),
        [WS_METHODS.teamThreadInboxResolve]: ({ inboxId }) =>
          multiplayerThreads
            .resolveInboxItem(options.session, inboxId)
            .pipe(Effect.map((resolved) => ({ resolved }))),
        [WS_METHODS.teamMemberProvidersList]: () =>
          teamMesh
            .listMemberProviders(options.session)
            .pipe(Effect.map((accounts) => ({ accounts }))),
        [WS_METHODS.teamMemberProvidersSave]: (input) =>
          teamMesh.saveMemberProvider(options.session, input),
        [WS_METHODS.teamMemberProvidersRemove]: (input) =>
          teamMesh
            .removeMemberProvider(options.session, input)
            .pipe(Effect.map((removed) => ({ removed }))),
      });
    }),
  );

/** T4's server-lifetime services, so every connection shares one instance of each. */
export const shared = Effect.gen(function* () {
  const services = yield* Effect.context<
    | BrowserCredentials.BrowserCredentials
    | CompanyChannels.CompanyChannels
    | Connectors.Connectors
    | ConnectorGuard.ConnectorGuard
    | Email.Email
    | PolicyKernelService.PolicyKernelService
    | WebsiteAccessService.WebsiteAccessService
    | ArtifactShares.ArtifactShares
    | ArtifactStore.ArtifactStore
    | MuseBridge.MuseBridge
    | CompanyBrain.CompanyBrain
    | CompanyBrainSource.CompanyBrainSource
    | Team.Team
    | MuseReviews.MuseReviews
    | AgentRequests.AgentRequests
    | TeamMeshService.TeamMeshService
    | MultiplayerThreadsService.MultiplayerThreadsService
  >();
  const bridge = yield* Effect.serviceOption(AgentBridgeHub.AgentBridgeHub);
  return {
    museCompanies: Option.getOrUndefined(bridge)?.direct?.companies,
    layer: Layer.succeedContext(
      Context.pick(
        BrowserCredentials.BrowserCredentials,
        CompanyChannels.CompanyChannels,
        Connectors.Connectors,
        ConnectorGuard.ConnectorGuard,
        Email.Email,
        PolicyKernelService.PolicyKernelService,
        WebsiteAccessService.WebsiteAccessService,
        ArtifactShares.ArtifactShares,
        ArtifactStore.ArtifactStore,
        MuseBridge.MuseBridge,
        CompanyBrain.CompanyBrain,
        CompanyBrainSource.CompanyBrainSource,
        Team.Team,
        MuseReviews.MuseReviews,
        AgentRequests.AgentRequests,
        TeamMeshService.TeamMeshService,
        MultiplayerThreadsService.MultiplayerThreadsService,
      )(services),
    ),
  };
});
