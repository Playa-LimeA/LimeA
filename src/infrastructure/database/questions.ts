import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  askQuestionViews,
  askSettingsSchema,
  normalizeAskAnswers,
  parseAskInput,
  AskError,
  type ToolQuestion,
  type AnswerQuestionInput,
  type AskInput,
} from '../../shared/contracts/tools/ask.ts';
import { fail } from './errors.ts';
const id = z.string().min(1).max(192);
export function createQuestionRepositories(db: DatabaseSync, transact: <T>(action: () => T) => T) {
  const exists = () =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_questions'").get());
  function getQuestion(value: string): ToolQuestion | null {
    if (!exists()) return null;
    const row = db.prepare('SELECT * FROM tool_questions WHERE question_id=?').get(id.parse(value));
    if (!row) return null;
    const deadlineAt = row['deadline_at'] === null ? null : Number(row['deadline_at']);
    return {
      questionId: String(row['question_id']),
      executionId: String(row['execution_id']),
      runId: String(row['run_id']),
      sessionId: String(row['session_id']),
      questions: JSON.parse(String(row['questions_json'])),
      timeoutMs: row['timeout_ms'] === null ? null : Number(row['timeout_ms']),
      deadlineAt,
      remainingMs: deadlineAt === null ? null : Math.max(0, deadlineAt - Date.now()),
      status: row['status'] as ToolQuestion['status'],
      answers: row['answers_json'] === null ? null : JSON.parse(String(row['answers_json'])),
      createdAt: Number(row['created_at']),
      decidedAt: row['decided_at'] === null ? null : Number(row['decided_at']),
    };
  }
  function saveDecision(
    questionId: string,
    status: 'answered' | 'timeout' | 'cancelled',
    answers: unknown,
  ) {
    db.prepare(
      "UPDATE tool_questions SET status=?,answers_json=?,decided_at=? WHERE question_id=? AND status='pending'",
    ).run(status, JSON.stringify(answers), Date.now(), questionId);
    return getQuestion(questionId)!;
  }
  return {
    getQuestion,
    createQuestion(value: {
      questionId: string;
      executionId: string;
      questions: AskInput;
      timeoutMs: number | null;
    }): ToolQuestion {
      const questionId = id.parse(value.questionId);
      const executionId = id.parse(value.executionId);
      const input = parseAskInput(value.questions);
      const timeoutMs = askSettingsSchema.parse({
        askAnswerTimeoutMs: value.timeoutMs,
      }).askAnswerTimeoutMs;
      const questions = askQuestionViews(input);
      return transact(() => {
        const execution = db
          .prepare(
            'SELECT t.name,t.input_json,t.status AS tool_status,t.run_id,r.session_id,r.status AS run_status FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE t.execution_id=?',
          )
          .get(executionId);
        if (
          !execution ||
          execution['name'] !== 'Ask' ||
          execution['run_status'] !== 'running' ||
          execution['tool_status'] !== 'running'
        )
          fail('ask-expired', '询问运行已失效');
        if (
          JSON.stringify(parseAskInput(JSON.parse(String(execution['input_json'])))) !==
          JSON.stringify(input)
        )
          fail('ask-invalid-input', '询问参数与执行记录不一致');
        const previous = db
          .prepare('SELECT question_id FROM tool_questions WHERE execution_id=?')
          .get(executionId);
        if (previous) return getQuestion(String(previous['question_id']))!;
        const now = Date.now();
        db.prepare(
          "INSERT INTO tool_questions(question_id,execution_id,run_id,session_id,questions_json,timeout_ms,deadline_at,status,created_at) VALUES(?,?,?,?,?,?,?,'pending',?)",
        ).run(
          questionId,
          executionId,
          String(execution['run_id']),
          String(execution['session_id']),
          JSON.stringify(questions),
          timeoutMs,
          timeoutMs === null ? null : now + timeoutMs,
          now,
        );
        return getQuestion(questionId)!;
      });
    },
    listQuestions(sessionId: string): ToolQuestion[] {
      if (!exists()) return [];
      return db
        .prepare(
          "SELECT q.question_id FROM tool_questions q JOIN runs r ON r.run_id=q.run_id WHERE q.session_id=? AND q.status='pending' AND r.status='running' ORDER BY q.created_at,q.question_id LIMIT 4",
        )
        .all(id.parse(sessionId))
        .map((row) => getQuestion(String(row['question_id']))!);
    },
    answerQuestion(value: AnswerQuestionInput): ToolQuestion {
      return transact(() => {
        const record = getQuestion(value.questionId) ?? fail('ask-expired', '询问已失效');
        let answers;
        try {
          answers = normalizeAskAnswers(record.questions, value.answers);
        } catch (error) {
          if (error instanceof AskError) fail(error.code, error.message);
          throw error;
        }
        if (record.status === 'answered') {
          if (JSON.stringify(record.answers) !== JSON.stringify(answers))
            fail('ask-answer-conflict', '问题已提交不同答案');
          return record;
        }
        if (
          record.status !== 'pending' ||
          db.prepare('SELECT status FROM runs WHERE run_id=?').get(record.runId)?.['status'] !==
            'running'
        )
          fail('ask-expired', '询问已失效');
        if (record.deadlineAt !== null && Date.now() >= record.deadlineAt)
          return saveDecision(record.questionId, 'timeout', []);
        return saveDecision(record.questionId, 'answered', answers);
      });
    },
    settleQuestion(value: { questionId: string; reason: 'timeout' | 'cancelled' }): ToolQuestion {
      return transact(() => {
        const record = getQuestion(value.questionId) ?? fail('ask-expired', '询问已失效');
        if (record.status !== 'pending') return record;
        if (
          value.reason === 'timeout' &&
          (record.deadlineAt === null || record.deadlineAt > Date.now())
        )
          return record;
        return saveDecision(record.questionId, value.reason, []);
      });
    },
  };
}
