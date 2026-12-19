/**
 * The workflow graph.
 *
 * A fixed graph, not a free-form society: this job has known roles, known
 * dependencies and a known acceptance policy. Omega runs it in supersteps,
 * checkpoints after every one, and resumes from the last completed step after a
 * crash.
 *
 *   ingest -> probe -> scout -> parse -> triage
 *   triage -> engineer -> parse -> repair -> regression -> sonar -> auditor -> parse -> acceptance -> accept
 *   accept -> compose -> publish -> verified
 *   accept -> repair      (loop, at most 2 extra passes, only when retryable)
 *   accept -> blocked     (fallback)
 *   triage -> blocked     (fallback)
 */
import type { AgentWorkflow } from "@future-agi/omega-core";

export const WORKFLOW_ID = "contractkeeper.nightly-repair";

export function buildWorkflow(): AgentWorkflow {
  return {
    id: WORKFLOW_ID,
    name: "ContractKeeper nightly contract repair",
    version: "1.0.0",
    description:
      "Find a silently broken API contract, repair it through Tirion, verify it independently, gate it on SonarQube, and publish one evidence-carrying pull request.",
    entryNodeIds: ["ingest"],
    outputNodeId: "verified",
    nodes: [
      { id: "ingest", kind: "input", label: "Task input" },
      {
        id: "probe_candidate",
        kind: "tool",
        label: "Reproduce against the candidate",
        config: { tool: "probe_candidate", arguments: { taskId: "{{input.taskId}}" } }
      },
      {
        id: "scout",
        kind: "agent",
        label: "Contract Scout classifies the regression",
        config: { agentId: "scout", inputFrom: "nodes.probe_candidate" }
      },
      {
        id: "scout_parse",
        kind: "tool",
        label: "Parse Scout answer",
        config: { tool: "parse_scout", arguments: { taskId: "{{input.taskId}}", content: "{{nodes.scout.content}}" } }
      },
      { id: "triage", kind: "decision", label: "Safe to repair?" },
      {
        id: "engineer",
        kind: "agent",
        label: "Repair Engineer writes the instruction for Tirion",
        config: { agentId: "repair-engineer", inputFrom: "nodes.scout_parse" }
      },
      {
        id: "engineer_parse",
        kind: "tool",
        label: "Parse Repair Engineer answer",
        config: { tool: "parse_engineer", arguments: { content: "{{nodes.engineer.content}}" } }
      },
      {
        id: "repair",
        kind: "tool",
        label: "Tirion writes the patch",
        config: {
          tool: "tirion_repair",
          arguments: {
            taskId: "{{input.taskId}}",
            instruction: "{{nodes.engineer_parse.content.instruction}}",
            restores: "{{nodes.engineer_parse.content.restores}}",
            keeps: "{{nodes.engineer_parse.content.keeps}}"
          }
        }
      },
      {
        id: "regression",
        kind: "tool",
        label: "Existing tests and consumer probes",
        config: { tool: "run_regression", arguments: { taskId: "{{input.taskId}}" } }
      },
      {
        id: "sonar",
        kind: "tool",
        label: "SonarQube gate for the repaired commit",
        config: { tool: "sonar_gate", arguments: { taskId: "{{input.taskId}}", commit: "{{nodes.repair.content.commit}}" } }
      },
      {
        id: "remediate",
        kind: "tool",
        label: "Remediation cycle: findings to scoped correction to fresh gate",
        config: {
          tool: "sonar_remediate",
          arguments: { taskId: "{{input.taskId}}", commit: "{{nodes.repair.content.commit}}" }
        }
      },
      {
        id: "audit_packet",
        kind: "tool",
        label: "Assemble the audit packet from evidence",
        config: { tool: "audit_packet", arguments: { taskId: "{{input.taskId}}" } }
      },
      {
        id: "auditor",
        kind: "agent",
        label: "Compatibility Auditor challenges the repair",
        config: { agentId: "auditor", inputFrom: "nodes.audit_packet" }
      },
      {
        id: "auditor_parse",
        kind: "tool",
        label: "Parse Auditor verdict",
        config: { tool: "parse_auditor", arguments: { taskId: "{{input.taskId}}", content: "{{nodes.auditor.content}}" } }
      },
      {
        id: "acceptance",
        kind: "tool",
        label: "Acceptance policy",
        config: { tool: "acceptance", arguments: { taskId: "{{input.taskId}}" } }
      },
      { id: "accept", kind: "decision", label: "Verified?" },
      {
        id: "compose",
        kind: "tool",
        label: "Compose the pull request body from evidence",
        config: { tool: "compose_pr", arguments: { taskId: "{{input.taskId}}" } }
      },
      {
        id: "publish",
        kind: "tool",
        label: "Publish one pull request",
        config: {
          tool: "publish_pr",
          arguments: {
            taskId: "{{input.taskId}}",
            title: "{{nodes.compose.content.title}}",
            body: "{{nodes.compose.content.body}}"
          }
        }
      },
      { id: "verified", kind: "output", label: "Verified repair" },
      { id: "blocked", kind: "output", label: "Blocked, needs a human" }
    ],
    edges: [
      { id: "e1", source: "ingest", target: "probe_candidate" },
      { id: "e2", source: "probe_candidate", target: "scout" },
      { id: "e3", source: "scout", target: "scout_parse" },
      { id: "e4", source: "scout_parse", target: "triage" },
      {
        id: "e5",
        source: "triage",
        target: "engineer",
        kind: "branch",
        condition: { path: "output.content.classification", equals: "safe-repair-candidate" }
      },
      { id: "e6", source: "triage", target: "blocked", kind: "fallback" },
      { id: "e7", source: "engineer", target: "engineer_parse" },
      { id: "e8", source: "engineer_parse", target: "repair" },
      { id: "e9", source: "repair", target: "regression" },
      { id: "e10", source: "regression", target: "sonar" },
      // A failing gate is not the end of the task: the findings are turned into a
      // scoped correction and the gate is asked again for the new commit. A gate
      // that already passes goes straight on to the audit packet.
      {
        id: "e11",
        source: "sonar",
        target: "remediate",
        kind: "branch",
        condition: { path: "output.content.state", equals: "ERROR" }
      },
      { id: "e11b", source: "sonar", target: "audit_packet", kind: "fallback" },
      { id: "e11c", source: "remediate", target: "audit_packet" },
      { id: "e12", source: "audit_packet", target: "auditor" },
      { id: "e13", source: "auditor", target: "auditor_parse" },
      { id: "e14", source: "auditor_parse", target: "acceptance" },
      { id: "e15", source: "acceptance", target: "accept" },
      {
        id: "e16",
        source: "accept",
        target: "compose",
        kind: "branch",
        condition: { path: "output.content.verified", equals: true }
      },
      {
        id: "e17",
        source: "accept",
        target: "repair",
        kind: "branch",
        label: "bounded retry",
        loop: { until: { path: "output.content.retryable", equals: false }, maxPasses: 2 }
      },
      { id: "e18", source: "accept", target: "blocked", kind: "fallback" },
      { id: "e19", source: "compose", target: "publish" },
      {
        id: "e20",
        source: "publish",
        target: "verified",
        kind: "branch",
        condition: { path: "output.content.published", equals: true }
      },
      { id: "e21", source: "publish", target: "blocked", kind: "fallback" }
    ],
    metadata: {
      acceptance: "src/verification/acceptance.ts",
      protectedPaths: "contracts/protected-paths.json",
      retryCap: 2
    }
  };
}

/** Nodes in the order a run reaches them, for the demo and the report. */
export const WORKFLOW_ORDER = [
  "ingest",
  "probe_candidate",
  "scout",
  "scout_parse",
  "triage",
  "engineer",
  "engineer_parse",
  "repair",
  "regression",
  "sonar",
  "audit_packet",
  "auditor",
  "auditor_parse",
  "acceptance",
  "accept",
  "compose",
  "publish",
  "verified"
] as const;
