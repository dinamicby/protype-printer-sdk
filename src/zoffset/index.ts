/**
 * Z-offset → конфиг принтера: одна модель на киоск, хаб и мобилку.
 *
 * Чистая: ни React, ни fetch. Клиент сам читает принтер (gcode/help,
 * configfile, probe) и отдаёт сырые ответы сюда. Тексты, окна и потоки
 * записи у каждого клиента свои — общие здесь цели, формула, запреты,
 * команда и проверка очереди.
 */
export { formatOffset, gapDirection, roundMm, sameOffset, TOLERANCE_MM, type Gap } from './numbers';
export {
  APPLY_ENDSTOP_COMMAND,
  APPLY_PROBE_COMMAND,
  defaultTarget,
  planSave,
  STAGE_COMMAND,
  type Method,
  type Plan,
  type PlanOptions,
  type Snapshot,
  type Target,
  type Tool,
} from './plan';
export {
  isStaged,
  otherPendingSections,
  pendingSignature,
  pendingTargets,
  stagedFor,
  unmetExpectations,
  writeExpectations,
  type Expectation,
  type StagedTarget,
} from './queue';
export {
  plannedOffset,
  recheckStage,
  stageBlock,
  stageCommand,
  staleValue,
  type Block,
  type Fresh,
  type Live,
  type Recheck,
} from './stage';
