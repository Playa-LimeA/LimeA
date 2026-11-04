import type { DatabaseSync } from 'node:sqlite';
import { browserAssistanceQuestion } from '../../shared/contracts/browser-assistance.ts';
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
import {
  parsePopQuizInput,
  popQuizGradesSchema,
  continuePopQuizInputSchema,
  type ContinuePopQuizInput,
  type PopQuizGrade,
} from '../../shared/contracts/tools/pop-quiz.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { fail } from './errors.ts';
const id = z.string().min(1).max(192);
export function createQuestionRepositories(db: DatabaseSync, transact: <T>(action: () => T) => T) {
  const reviewsAvailable = db
    .prepare('PRAGMA table_info(tool_questions)')
    .all()
    .some((row) => row['name'] === 'quiz_grades_json');
  const exists = () =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_questions'").get());
  function getQuestion(value: string): ToolQuestion | null {
    if (!exists()) return null;
    const row = db
      .prepare(
        'SELECT q.*,t.name AS tool_name,r.status AS run_status FROM tool_questions q JOIN tool_executions t ON t.execution_id=q.execution_id JOIN runs r ON r.run_id=q.run_id WHERE q.question_id=?',
      )
      .get(id.parse(value));
    if (!row) return null;
    const deadlineAt = row['deadline_at'] === null ? null : Number(row['deadline_at']);
    return {
      questionId: String(row['question_id']),
      executionId: String(row['execution_id']),
      runId: String(row['run_id']),
      sessionId: String(row['session_id']),
      purpose:
        row['tool_name'] === 'PopQuiz'
          ? 'pop-quiz'
          : row['tool_name'] === 'BrowserControl'
            ? 'browser-assistance'
            : 'ask',
      ...(reviewsAvailable && row['tool_name'] === 'PopQuiz' && row['status'] === 'answered'
        ? {
            review: {
              reviewerName: String(row['quiz_reviewer_name']),
              status:
                row['quiz_grades_json'] !== null
                  ? ('graded' as const)
                  : row['run_status'] === 'running'
                    ? ('checking' as const)
                    : ('interrupted' as const),
              grades:
                row['quiz_grades_json'] === null
                  ? null
                  : popQuizGradesSchema.parse(JSON.parse(String(row['quiz_grades_json']))),
              continuedAt:
                row['quiz_continued_at'] == null ? null : Number(row['quiz_continued_at']),
              awaitingContinue:
                row['quiz_grades_json'] !== null &&
                row['quiz_continued_at'] == null &&
                row['run_status'] === 'running',
            },
          }
        : {}),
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
      toolName?: 'Ask' | 'PopQuiz' | 'BrowserControl';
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
      const toolName = value.toolName ?? 'Ask';
      return transact(() => {
        const execution = db
          .prepare(
            'SELECT t.name,t.input_json,t.status AS tool_status,t.run_id,r.session_id,r.status AS run_status FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE t.execution_id=?',
          )
          .get(executionId);
        if (
          !execution ||
          execution['name'] !== toolName ||
          execution['run_status'] !== 'running' ||
          execution['tool_status'] !== 'running'
        )
          fail('ask-expired', '询问运行已失效');
        const rawInput = JSON.parse(String(execution['input_json']));
        const executionQuestions =
          toolName === 'PopQuiz'
            ? { questions: parsePopQuizInput(rawInput).questions }
            : toolName === 'BrowserControl'
              ? browserAssistanceQuestion(rawInput)
              : parseAskInput(rawInput);
        if (toolName === 'BrowserControl' && timeoutMs !== null)
          fail('ask-invalid-input', '人工接管不得自动超时继续');
        if (JSON.stringify(executionQuestions) !== JSON.stringify(input))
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
        if (toolName === 'PopQuiz' && reviewsAvailable) {
          const character = db
            .prepare(
              "SELECT json_extract(v.summary,'$.name') AS name FROM run_characters c JOIN character_revisions v ON v.character_id=json_extract(c.snapshot,'$.characterId') AND v.revision=json_extract(c.snapshot,'$.revision') WHERE c.run_id=? AND v.character_id<>?",
            )
            .get(String(execution['run_id']), BLANK_CHARACTER_ID);
          db.prepare('UPDATE tool_questions SET quiz_reviewer_name=? WHERE question_id=?').run(
            character?.['name'] ? String(character['name']) : 'LimeA',
            questionId,
          );
        }
        return getQuestion(questionId)!;
      });
    },
    listQuestions(sessionId: string): ToolQuestion[] {
      if (!exists()) return [];
      return db
        .prepare(
          reviewsAvailable
            ? "SELECT q.question_id FROM tool_questions q JOIN runs r ON r.run_id=q.run_id JOIN tool_executions t ON t.execution_id=q.execution_id WHERE q.session_id=? AND ((q.status='pending' AND r.status='running') OR (t.name='PopQuiz' AND q.status='answered')) ORDER BY (q.status='pending') DESC,q.created_at DESC,q.question_id LIMIT 4"
            : "SELECT q.question_id FROM tool_questions q JOIN runs r ON r.run_id=q.run_id WHERE q.session_id=? AND q.status='pending' AND r.status='running' ORDER BY q.created_at,q.question_id LIMIT 4",
        )
        .all(id.parse(sessionId))
        .map((row) => getQuestion(String(row['question_id']))!);
    },
    gradePopQuiz(value: {
      questionId: string;
      executionId: string;
      runId: string;
      grades: PopQuizGrade[];
    }): ToolQuestion {
      return transact(() => {
        const record = getQuestion(id.parse(value.questionId)) ?? fail('ask-expired', '抽查已失效');
        const execution = db
          .prepare('SELECT name,status,run_id,input_json FROM tool_executions WHERE execution_id=?')
          .get(id.parse(value.executionId));
        if (
          !reviewsAvailable ||
          record.purpose !== 'pop-quiz' ||
          record.status !== 'answered' ||
          record.runId !== value.runId ||
          !execution ||
          execution['name'] !== 'PopQuiz' ||
          execution['status'] !== 'running' ||
          execution['run_id'] !== value.runId ||
          db.prepare('SELECT status FROM runs WHERE run_id=?').get(value.runId)?.['status'] !==
            'running'
        )
          fail('ask-expired', '只能批改当前运行中已提交的抽查');
        const input = parsePopQuizInput(JSON.parse(String(execution['input_json'])));
        const grades = popQuizGradesSchema.parse(value.grades);
        if (
          input.action !== 'grade' ||
          input.quizId !== record.questionId ||
          JSON.stringify(input.grades) !== JSON.stringify(grades) ||
          grades.length !== record.questions.length ||
          record.questions.some((q) => !grades.some((g) => g.id === q.id))
        )
          fail('ask-answer-invalid', '批改必须匹配本次抽查的所有题目');
        const ordered = record.questions.map((q) => grades.find((g) => g.id === q.id)!);
        if (
          record.answers?.some(
            (answer) =>
              answer.selected.length === 0 &&
              !answer.custom &&
              ordered.find((grade) => grade.id === answer.id)?.verdict !== 'uncertain',
          )
        )
          fail('ask-answer-invalid', '未作答的题目必须标记为不确定');
        const encoded = JSON.stringify(ordered);
        if (record.review?.grades && JSON.stringify(record.review.grades) !== encoded)
          fail('ask-answer-conflict', '抽查已有不同的批改结果');
        db.prepare('UPDATE tool_questions SET quiz_grades_json=? WHERE question_id=?').run(
          encoded,
          record.questionId,
        );
        return getQuestion(record.questionId)!;
      });
    },
    continuePopQuiz(value: ContinuePopQuizInput): ToolQuestion {
      const input = continuePopQuizInputSchema.parse(value);
      return transact(() => {
        const record = getQuestion(input.questionId) ?? fail('ask-expired', '抽查已失效');
        if (
          record.purpose !== 'pop-quiz' ||
          record.status !== 'answered' ||
          !record.review ||
          record.review.status === 'checking'
        )
          fail('ask-expired', '抽查尚未结束');
        db.prepare(
          'UPDATE tool_questions SET quiz_continued_at=COALESCE(quiz_continued_at,?) WHERE question_id=?',
        ).run(Date.now(), record.questionId);
        return getQuestion(record.questionId)!;
      });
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
