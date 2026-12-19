// Pure domain rules mirrored from GOLD FIRST 40_車両予定カレンダー.gs.
// No I/O here: Edge Functions/RPC must call these rules only after staff auth.
export const SCHEDULE_STATES = Object.freeze(['予定','進行中','完了','取消']);

export function canStart(schedule, type) {
  return Boolean(type?.use_start_action) && schedule?.status === '予定';
}

export function startSchedule(schedule, type, currentVehicleStatus, now) {
  if (!canStart(schedule, type)) throw new Error('この予定は開始できません。');
  return {
    ...schedule,
    status: '進行中',
    started_at: now,
    previous_vehicle_status: schedule.previous_vehicle_status || currentVehicleStatus || null,
    vehicle_status: type.in_progress_vehicle_status || currentVehicleStatus || null
  };
}

export function completeSchedule(schedule, type, currentVehicleStatus, loanerStartPreviousStatus, now) {
  if (!['予定','進行中'].includes(schedule?.status)) throw new Error('この予定は完了できません。');
  let nextStatus = currentVehicleStatus || null;
  if (type.completion_action === 'set_status') nextStatus = type.completed_vehicle_status || nextStatus;
  if (type.completion_action === 'restore_previous') {
    nextStatus = schedule.schedule_type_name_snapshot === '代車返却'
      ? (loanerStartPreviousStatus || null)
      : (schedule.previous_vehicle_status || null);
  }
  return {...schedule,status:'完了',completed_at:now,vehicle_status:nextStatus};
}

export function cancelSchedule(schedule, now) {
  if (!['予定','進行中'].includes(schedule?.status)) throw new Error('この予定は取消できません。');
  return {...schedule,status:'取消',cancelled_at:now};
}

export function shouldUpsertOpenSchedule(existing, incomingDate) {
  return Boolean(existing && ['予定','進行中'].includes(existing.status) && existing.scheduled_on !== incomingDate);
}
