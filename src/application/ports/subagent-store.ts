import type {
  AgentTask,
  AgentEvent,
  SubagentSettings,
  AgentSettingsChange,
  AgentUsageReport,
} from '../../shared/contracts/subagents.ts';
export interface SubagentStore {
  getSubagentSettings(): Promise<SubagentSettings>;
  changeSubagentSettings(change: AgentSettingsChange): Promise<SubagentSettings>;
  createAgentTask(task: AgentTask & { notifyParent?: boolean }): Promise<AgentTask>;
  listAgentTasks(input: {
    rootSessionId?: string;
    agentId?: string;
    parentRunId?: string;
    active?: boolean;
  }): Promise<AgentTask[]>;
  getAgentTask(input: {
    taskId?: string;
    childRunId?: string;
    childSessionId?: string;
  }): Promise<AgentTask | null>;
  bindAgentRun(input: { taskId: string; runId: string }): Promise<AgentTask>;
  finishAgentTask(input: {
    taskId: string;
    status: AgentTask['status'];
    result: string;
    errorCode?: string;
  }): Promise<AgentTask>;
  cancelAgentTask(taskId: string): Promise<AgentTask>;
  cancelAgentChildren(runId: string): Promise<AgentTask[]>;
  getAgentSend(input: {
    rootSessionId: string;
    agentId: string;
    requestKey: string;
    message: string;
  }): Promise<AgentTask | null>;
  addAgentEvent(input: {
    runId: string;
    taskId?: string;
    kind: AgentEvent['kind'];
    text: string;
    requestKey: string;
    notifyParent?: boolean;
  }): Promise<AgentEvent>;
  pendingAgentEvents(sessionId: string): Promise<AgentEvent[]>;
  readAgentEvents(input: {
    runId: string;
    pending?: boolean;
    delivered?: boolean;
  }): Promise<AgentEvent[]>;
  stageAgentEvents(input: {
    runId: string;
    stepId: string;
    eventIds: number[];
    deliveryRunId?: string;
    beforePartOrdinal?: number;
  }): Promise<void>;
  acknowledgeAgentEvents(stepId: string): Promise<void>;
  setAgentWaiting(input: { runId: string; waiting: boolean }): Promise<void>;
  isAgentWaiting(runId: string): Promise<boolean>;
  closeAgentInbox(runId: string): Promise<boolean>;
  getAgentUsage(runId: string): Promise<AgentUsageReport>;
  setAgentWriteWaiting(input: { runId: string; waiting: boolean }): Promise<void>;
  recoverAgentTasks(): Promise<void>;
}
