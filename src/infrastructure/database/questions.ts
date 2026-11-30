import type { DatabaseSync } from 'node:sqlite';
import { isTeamOnboardingInput } from '../../shared/contracts/team-notice.ts';
import { browserAssistanceQuestion } from '../../shared/contracts/browser-assistance.ts';
import { z } from 'zod';
import {
  askQuestionViews,
  askAnswerSourcesSchema,
  askSettingsSchema,
  normalizeAskAnswers,
  parseAskInput,
  parseTeamWorkAskInput,
  readSavedAskAnswers,
  teamWorkAnswerInputSchema,
  AskError,
  type AskAnswer,
  type AskAnswerSources,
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
import { isTeamWorkQuestion, teamWorkQuestionPrefix } from '../../shared/contracts/team-work.ts';
import { currentWorkOwner } from './team-work.ts';
import { queuedRunRequestKey } from './session-inputs.ts';
import { fail } from './errors.ts';
const id = z.string().min(1).max(192);

type QuestionRoute = {
  parentId: string;
  childId: string | null;
  workRunId: string;
  sessionId: string;
  characterId: string;
  deliveryClosed: number;
  roleAnswersJson: string | null;
  answerSourcesJson: string | null;
};

function normalized(questions: ToolQuestion['questions'], answers: unknown): AskAnswer[] {
  try {
    return normalizeAskAnswers(questions, answers);
  } catch (error) {
    if (error instanceof AskError) fail(error.code, error.message);
    throw error;
  }
}

function roleAnswers(questions: ToolQuestion['questions'], answers: AskAnswer[]): AskAnswer[] {
  if (questions.length === 0 && answers.length === 0) return [];
  const checked = normalized(questions, answers);
  if (checked.some((answer) => !answer.selected.length && answer.custom === undefined))
    fail('ask-answer-invalid', '角色只能提交其已确定的答案');
  return checked;
}

export function createQuestionRepositories(db: DatabaseSync, transact: <T>(action: () => T) => T) {
  const reviewsAvailable = db
    .prepare('PRAGMA table_info(tool_questions)')
    .all()
    .some((row) => row['name'] === 'quiz_grades_json');
  const exists = () =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_questions'").get());
  const teamWorkAvailable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_work_questions'").get(),
  );
  function routeFor(questionId: string): QuestionRoute | undefined {
    if (!teamWorkAvailable) return undefined;
    return db
      .prepare(
        `SELECT q.parent_question_id AS parentId,q.child_question_id AS childId,
                t.work_run_id AS workRunId,t.source_session_id AS sessionId,
                t.character_id AS characterId,t.delivery_closed AS deliveryClosed,
                q.role_answers_json AS roleAnswersJson,
                q.answer_sources_json AS answerSourcesJson
         FROM team_work_questions q JOIN team_work_tasks t USING(task_id)
         WHERE q.parent_question_id=? OR q.child_question_id=?`,
      )
      .get(questionId, questionId) as QuestionRoute | undefined;
  }
  function getQuestion(value: string): ToolQuestion | null {
    if (!exists()) return null;
    const row = db
      .prepare(
        'SELECT q.*,t.name AS tool_name,r.status AS run_status FROM tool_questions q JOIN tool_executions t ON t.execution_id=q.execution_id JOIN runs r ON r.run_id=q.run_id WHERE q.question_id=?',
      )
      .get(id.parse(value));
    if (!row) return null;
    const deadlineAt = row['deadline_at'] === null ? null : Number(row['deadline_at']);
    const route = routeFor(value);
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
      answers:
        row['answers_json'] === null ? null : readSavedAskAnswers(String(row['answers_json'])),
      ...(route &&
        (route.parentId === value
          ? {
              delegatedTo: { characterId: route.characterId, sessionId: route.sessionId },
              ...(route.childId && { relatedQuestionId: route.childId }),
              ...(route.answerSourcesJson && {
                answerSources: askAnswerSourcesSchema.parse(JSON.parse(route.answerSourcesJson)),
              }),
            }
          : { relatedQuestionId: route.parentId })),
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
  function liveRun(runId: string): boolean {
    return (
      db.prepare('SELECT status FROM runs WHERE run_id=?').get(runId)?.['status'] === 'running'
    );
  }
  function due(question: ToolQuestion, now = Date.now()): boolean {
    return question.deadlineAt !== null && now >= question.deadlineAt;
  }
  function parentForRole(
    runId: string,
    inputId: string,
  ): {
    route: QuestionRoute;
    parent: ToolQuestion;
  } {
    const parentId = inputId.slice(teamWorkQuestionPrefix.length);
    const route = routeFor(parentId);
    const parent = getQuestion(parentId);
    const role = db
      .prepare(
        `SELECT r.session_id,c.character_id,json_extract(rc.snapshot,'$.characterId') AS run_role
         FROM runs r JOIN conversation_characters c USING(session_id)
         JOIN run_characters rc USING(run_id)
         JOIN session_inputs i ON i.run_id=r.run_id AND i.session_id=r.session_id
          AND i.input_id=r.input_message_id
         WHERE r.run_id=? AND i.input_id=? AND r.request_key=?
          AND i.request_key=i.input_id AND i.state='dispatched'`,
      )
      .get(runId, inputId, queuedRunRequestKey(inputId));
    if (
      !route ||
      route.parentId !== parentId ||
      !parent ||
      parent.runId !== route.workRunId ||
      !role ||
      role.session_id !== route.sessionId ||
      role.character_id !== route.characterId ||
      role.run_role !== route.characterId ||
      !activeRecipient(route)
    )
      fail('ask-expired', '原 Work 问题已不属于此角色');
    return { route, parent };
  }
  function activeRecipient(route: QuestionRoute): boolean {
    return route.deliveryClosed === 0 && currentWorkOwner(db, route.sessionId, route.characterId);
  }
  function settleParent(route: QuestionRoute, reason: 'timeout' | 'cancelled'): ToolQuestion {
    if (route.childId) saveDecision(route.childId, reason, []);
    return saveDecision(route.parentId, reason, []);
  }
  function answerParent(
    route: QuestionRoute,
    answers: AskAnswer[],
    sources: AskAnswerSources,
  ): ToolQuestion {
    db.prepare(
      'UPDATE team_work_questions SET answer_sources_json=? WHERE parent_question_id=?',
    ).run(JSON.stringify(sources), route.parentId);
    return saveDecision(route.parentId, 'answered', answers);
  }
  return {
    getQuestion,
    createQuestion(value: {
      questionId: string;
      executionId: string;
      toolName?: 'Ask' | 'PopQuiz' | 'BrowserControl';
      questions: AskInput;
      timeoutMs: number | null;
      roleAnswers?: AskAnswer[];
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
            'SELECT t.name,t.input_json,t.status AS tool_status,t.run_id,r.session_id,r.input_message_id,r.status AS run_status FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE t.execution_id=?',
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
        const inputId = String(execution['input_message_id']);
        const forwarded =
          toolName === 'Ask' && isTeamWorkQuestion(inputId)
            ? parseTeamWorkAskInput(rawInput)
            : null;
        const executionQuestions = forwarded
          ? { questions: forwarded.questions }
          : toolName === 'PopQuiz'
            ? { questions: parsePopQuizInput(rawInput).questions }
            : toolName === 'BrowserControl'
              ? browserAssistanceQuestion(rawInput)
              : parseAskInput(rawInput);
        if (toolName === 'BrowserControl' && timeoutMs !== null)
          fail('ask-invalid-input', '人工接管不得自动超时继续');
        if (JSON.stringify(executionQuestions) !== JSON.stringify(input))
          fail('ask-invalid-input', '询问参数与执行记录不一致');
        if (
          (!forwarded && value.roleAnswers !== undefined) ||
          (forwarded &&
            JSON.stringify(forwarded.roleAnswers ?? []) !== JSON.stringify(value.roleAnswers))
        )
          fail('ask-invalid-input', '角色答案与执行记录不一致');
        const previous = db
          .prepare('SELECT question_id FROM tool_questions WHERE execution_id=?')
          .get(executionId);
        if (previous) return getQuestion(String(previous['question_id']))!;
        const onboarding = isTeamOnboardingInput(inputId);
        if (
          onboarding &&
          toolName === 'Ask' &&
          db
            .prepare(
              "SELECT 1 FROM tool_executions t JOIN tool_questions q ON q.execution_id=t.execution_id WHERE t.run_id=? AND t.name='Ask' LIMIT 1",
            )
            .get(String(execution['run_id']))
        )
          fail('ask-onboarding-already-issued', '本轮入驻询问已发出');
        const now = Date.now();
        const source = forwarded ? parentForRole(String(execution['run_id']), inputId) : null;
        let delegatedAnswers: AskAnswer[] | undefined;
        if (source) {
          const { route, parent } = source;
          if (
            route.childId ||
            parent.status !== 'pending' ||
            !liveRun(parent.runId) ||
            due(parent, now)
          )
            fail('ask-expired', '原 Work 问题已过期或已转问');
          if (
            questions.some(
              (question) =>
                JSON.stringify(question) !==
                JSON.stringify(parent.questions.find((item) => item.id === question.id)),
            )
          )
            fail('ask-invalid-input', '转问必须使用原题及原选项');
          delegatedAnswers = roleAnswers(
            parent.questions.filter(
              (item) => !questions.some((question) => question.id === item.id),
            ),
            value.roleAnswers!,
          );
        }
        const deadlineAt = source
          ? source.parent.deadlineAt
          : onboarding || timeoutMs === null
            ? null
            : now + timeoutMs;
        db.prepare(
          "INSERT INTO tool_questions(question_id,execution_id,run_id,session_id,questions_json,timeout_ms,deadline_at,status,created_at) VALUES(?,?,?,?,?,?,?,'pending',?)",
        ).run(
          questionId,
          executionId,
          String(execution['run_id']),
          String(execution['session_id']),
          JSON.stringify(questions),
          deadlineAt === null ? null : deadlineAt - now,
          deadlineAt,
          now,
        );
        if (source) {
          db.prepare(
            'UPDATE team_work_questions SET child_question_id=?,role_answers_json=? WHERE parent_question_id=?',
          ).run(questionId, JSON.stringify(delegatedAnswers), source.route.parentId);
        } else if (toolName === 'Ask' && teamWorkAvailable) {
          db.prepare(
            'INSERT INTO team_work_questions(parent_question_id,task_id) SELECT ?,task_id FROM team_work_tasks WHERE work_run_id=?',
          ).run(questionId, String(execution['run_id']));
        }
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
        const route = routeFor(record.questionId);
        if (route?.parentId === record.questionId) fail('ask-expired', '此问题由任务派发角色处理');
        const answers = normalized(record.questions, value.answers);
        if (record.status === 'answered') {
          if (JSON.stringify(record.answers) !== JSON.stringify(answers))
            fail('ask-answer-conflict', '问题已提交不同答案');
          return record;
        }
        if (record.status !== 'pending' || !liveRun(record.runId))
          fail('ask-expired', '询问已失效');
        if (route) {
          const parent = getQuestion(route.parentId);
          if (
            !parent ||
            parent.status !== 'pending' ||
            !liveRun(parent.runId) ||
            !activeRecipient(route)
          )
            return saveDecision(record.questionId, 'cancelled', []);
          if (due(parent)) {
            settleParent(route, 'timeout');
            return getQuestion(record.questionId)!;
          }
          const combined = normalized(parent.questions, [
            ...JSON.parse(route.roleAnswersJson!),
            ...answers,
          ]);
          const sources = combined.map(({ id }) => ({
            id,
            source: answers.some((answer) => answer.id === id)
              ? ('user' as const)
              : ('role' as const),
          }));
          answerParent(route, combined, sources);
        } else if (due(record)) {
          return saveDecision(record.questionId, 'timeout', []);
        }
        return saveDecision(record.questionId, 'answered', answers);
      });
    },
    answerTeamWorkQuestion(value: { executionId: string; answers: AskAnswer[] }): ToolQuestion {
      return transact(() => {
        const execution = db
          .prepare(
            `SELECT t.run_id,t.input_json,r.input_message_id FROM tool_executions t
             JOIN runs r USING(run_id)
             WHERE t.execution_id=? AND t.name='TeamWorkAnswer'
               AND t.status='running' AND r.status='running'`,
          )
          .get(id.parse(value.executionId));
        const inputId = String(execution?.['input_message_id'] ?? '');
        if (!execution || !isTeamWorkQuestion(inputId))
          fail('ask-expired', '交办答复必须来自原角色的待答运行');
        const intended = teamWorkAnswerInputSchema.parse(
          JSON.parse(String(execution['input_json'])),
        );
        if (JSON.stringify(intended.answers) !== JSON.stringify(value.answers))
          fail('ask-invalid-input', '角色答案与执行记录不一致');
        const { route, parent } = parentForRole(String(execution['run_id']), inputId);
        if (route.childId) fail('ask-answer-conflict', '原 Work 问题正在等待用户');
        const answers = roleAnswers(parent.questions, value.answers);
        if (parent.status === 'answered') {
          if (JSON.stringify(parent.answers) !== JSON.stringify(answers))
            fail('ask-answer-conflict', '问题已提交不同答案');
          return parent;
        }
        if (parent.status !== 'pending') return parent;
        if (!liveRun(parent.runId)) return settleParent(route, 'cancelled');
        if (due(parent)) return settleParent(route, 'timeout');
        return answerParent(
          route,
          answers,
          answers.map(({ id }) => ({ id, source: 'role' })),
        );
      });
    },
    settleQuestion(value: { questionId: string; reason: 'timeout' | 'cancelled' }): ToolQuestion {
      return transact(() => {
        const record = getQuestion(value.questionId) ?? fail('ask-expired', '询问已失效');
        if (record.status !== 'pending') return record;
        if (value.reason === 'timeout' && !due(record)) return record;
        const route = routeFor(record.questionId);
        if (route?.parentId === record.questionId) return settleParent(route, value.reason);
        if (route && value.reason === 'timeout') {
          const parent = getQuestion(route.parentId);
          if (parent?.status === 'pending' && liveRun(parent.runId)) {
            settleParent(route, 'timeout');
            return getQuestion(record.questionId)!;
          }
        }
        return saveDecision(record.questionId, value.reason, []);
      });
    },
  };
}
