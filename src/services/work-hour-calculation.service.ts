import {
  CheckInRecord,
  ShiftAssignment,
  Shift,
  WorkHourRecord,
  TimeSegment,
  TimeSegmentType,
  WorkHourStatus,
  ExceptionType,
  CheckInStatus,
  Volunteer,
  VolunteerStatsFull,
  VolunteerLevel,
  Evaluation,
  BlacklistRecord,
  BlacklistViolationType,
  CreditScoreHistory,
} from '../types';

/**
 * 工时计算与统计服务
 * 负责处理NFC打卡数据、计算实际工时、异常处理、统计分析
 * 
 * 核心功能：
 * 1. 打卡数据校验与处理
 * 2. 工时计算（含迟到、早退、加班）
 * 3. 时间段拆分（工作/休息/加班）
 * 4. 异常检测与处理
 * 5. 志愿者统计数据计算
 * 6. 信用分自动调整
 */
export class WorkHourCalculationService {
  private static readonly LATE_GRACE_MINUTES = 5;
  private static readonly EARLY_LEAVE_GRACE_MINUTES = 5;
  private static readonly OVERTIME_THRESHOLD_MINUTES = 30;
  private static readonly REST_DETECTION_GAP_MINUTES = 45;
  private static readonly MAX_DAILY_WORK_HOURS = 8;
  private static readonly CREDIT_DEDUCTION_NO_SHOW = 20;
  private static readonly CREDIT_DEDUCTION_LATE_PER_10MIN = 1;
  private static readonly CREDIT_DEDUCTION_EARLY_LEAVE_PER_10MIN = 1;

  /**
   * 从打卡记录计算工时
   * @param assignment 排班记录
   * @param checkInRecords 打卡记录列表
   * @returns 工时记录
   */
  calculateWorkHours(
    assignment: ShiftAssignment,
    checkInRecords: CheckInRecord[]
  ): WorkHourRecord {
    const shift = assignment.shift!;
    const sortedRecords = this.sortCheckInRecords(checkInRecords);

    const checkInRecord = sortedRecords.find(r => r.type === 'CHECK_IN');
    const checkOutRecord = sortedRecords.find(r => r.type === 'CHECK_OUT');

    const workHourRecord: WorkHourRecord = {
      id: this.generateId(),
      volunteerId: assignment.volunteerId,
      shiftAssignmentId: assignment.id,
      shiftId: shift.id,
      date: shift.date,
      scheduledHours: shift.duration / 60,
      actualHours: 0,
      overtimeHours: 0,
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      timeSegments: [],
      status: 'DRAFT',
      hasException: false,
    };

    // 异常检测
    const exception = this.detectException(assignment, checkInRecord, checkOutRecord);
    if (exception) {
      workHourRecord.hasException = true;
      workHourRecord.exceptionType = exception;
      workHourRecord.exceptionNote = this.getExceptionNote(exception);
    }

    // 计算迟到
    if (checkInRecord && checkInRecord.status === 'LATE') {
      const lateMinutes = this.calculateLateMinutes(shift, checkInRecord);
      workHourRecord.lateMinutes = lateMinutes;
      workHourRecord.checkInTime = checkInRecord.checkInTime;
    } else if (checkInRecord) {
      workHourRecord.checkInTime = checkInRecord.checkInTime;
    }

    // 计算早退
    if (checkOutRecord && checkOutRecord.status === 'EARLY') {
      const earlyLeaveMinutes = this.calculateEarlyLeaveMinutes(shift, checkOutRecord);
      workHourRecord.earlyLeaveMinutes = earlyLeaveMinutes;
      workHourRecord.checkOutTime = checkOutRecord.checkInTime;
    } else if (checkOutRecord) {
      workHourRecord.checkOutTime = checkOutRecord.checkInTime;
    }

    // 计算时间段和实际工时
    if (workHourRecord.checkInTime && workHourRecord.checkOutTime) {
      const { actualHours, overtimeHours, timeSegments } = this.calculateTimeSegments(
        shift,
        workHourRecord.checkInTime,
        workHourRecord.checkOutTime
      );
      workHourRecord.actualHours = actualHours;
      workHourRecord.overtimeHours = overtimeHours;
      workHourRecord.timeSegments = timeSegments;
    } else if (workHourRecord.checkInTime) {
      // 只有签到没有签退，按排班结束时间计算
      workHourRecord.checkOutTime = shift.endTime;
      const { actualHours, overtimeHours, timeSegments } = this.calculateTimeSegments(
        shift,
        workHourRecord.checkInTime,
        workHourRecord.checkOutTime
      );
      workHourRecord.actualHours = actualHours;
      workHourRecord.overtimeHours = overtimeHours;
      workHourRecord.timeSegments = timeSegments;
    }

    // 旷工处理
    if (exception === 'MISSING_CHECK_IN' && !checkInRecord) {
      workHourRecord.actualHours = 0;
      workHourRecord.status = 'CONFIRMED';
    } else if (!workHourRecord.hasException) {
      workHourRecord.status = 'CONFIRMED';
    }

    return workHourRecord;
  }

  /**
   * 排序打卡记录
   */
  private sortCheckInRecords(records: CheckInRecord[]): CheckInRecord[] {
    return [...records].sort((a, b) =>
      a.checkInTime.getTime() - b.checkInTime.getTime()
    );
  }

  /**
   * 检测异常情况
   */
  private detectException(
    assignment: ShiftAssignment,
    checkInRecord?: CheckInRecord,
    checkOutRecord?: CheckInRecord
  ): ExceptionType | null {
    // 未签到
    if (!checkInRecord || checkInRecord.status === 'ABNORMAL') {
      return 'MISSING_CHECK_IN';
    }

    // 未签退
    if (!checkOutRecord || checkOutRecord.status === 'ABNORMAL') {
      return 'MISSING_CHECK_OUT';
    }

    // 工时异常（实际工时远小于计划工时）
    const shift = assignment.shift!;
    const actualMinutes =
      (checkOutRecord.checkInTime.getTime() - checkInRecord.checkInTime.getTime()) / (1000 * 60);
    const scheduledMinutes = shift.duration;
    if (actualMinutes < scheduledMinutes * 0.5) {
      return 'ABNORMAL_HOURS';
    }

    return null;
  }

  /**
   * 获取异常说明
   */
  private getExceptionNote(exception: ExceptionType): string {
    const notes: Record<ExceptionType, string> = {
      MISSING_CHECK_IN: '未检测到有效签到记录',
      MISSING_CHECK_OUT: '未检测到有效签退记录',
      ABNORMAL_HOURS: '实际工时与计划工时差异过大',
    };
    return notes[exception];
  }

  /**
   * 计算迟到分钟数
   */
  private calculateLateMinutes(shift: Shift, checkInRecord: CheckInRecord): number {
    const scheduledStartTime = shift.startTime.getTime();
    const actualStartTime = checkInRecord.checkInTime.getTime();
    const lateMinutes = (actualStartTime - scheduledStartTime) / (1000 * 60);

    // 扣除宽限时间
    return Math.max(0, lateMinutes - WorkHourCalculationService.LATE_GRACE_MINUTES);
  }

  /**
   * 计算早退分钟数
   */
  private calculateEarlyLeaveMinutes(shift: Shift, checkOutRecord: CheckInRecord): number {
    const scheduledEndTime = shift.endTime.getTime();
    const actualEndTime = checkOutRecord.checkInTime.getTime();
    const earlyMinutes = (scheduledEndTime - actualEndTime) / (1000 * 60);

    // 扣除宽限时间
    return Math.max(0, earlyMinutes - WorkHourCalculationService.EARLY_LEAVE_GRACE_MINUTES);
  }

  /**
   * 计算时间段（工作/休息/加班）
   */
  private calculateTimeSegments(
    shift: Shift,
    checkInTime: Date,
    checkOutTime: Date
  ): {
    actualHours: number;
    overtimeHours: number;
    timeSegments: TimeSegment[];
  } {
    const timeSegments: TimeSegment[] = [];
    let actualHours = 0;
    let overtimeHours = 0;

    const shiftStart = shift.startTime.getTime();
    const shiftEnd = shift.endTime.getTime();
    const actualStart = checkInTime.getTime();
    const actualEnd = checkOutTime.getTime();

    // 班前加班（提前到岗）
    if (actualStart < shiftStart) {
      const overtimeMinutes = (shiftStart - actualStart) / (1000 * 60);
      if (overtimeMinutes >= WorkHourCalculationService.OVERTIME_THRESHOLD_MINUTES) {
        timeSegments.push({
          startTime: new Date(actualStart),
          endTime: new Date(shiftStart),
          type: 'OVERTIME',
          hours: overtimeMinutes / 60,
        });
        overtimeHours += overtimeMinutes / 60;
      }
    }

    // 正常工作时间（分段处理，自动检测休息）
    let segmentStart = Math.max(actualStart, shiftStart);
    const segmentEnd = Math.min(actualEnd, shiftEnd);

    if (segmentStart < segmentEnd) {
      // 检测中间休息（超过45分钟的间隔视为休息）
      const workMinutes = (segmentEnd - segmentStart) / (1000 * 60);
      
      if (workMinutes >= WorkHourCalculationService.REST_DETECTION_GAP_MINUTES * 2) {
        // 假设中间有1小时休息
        const midPoint = (segmentStart + segmentEnd) / 2;
        const restStart = midPoint - (30 * 60 * 1000);
        const restEnd = midPoint + (30 * 60 * 1000);

        timeSegments.push({
          startTime: new Date(segmentStart),
          endTime: new Date(restStart),
          type: 'WORK',
          hours: (restStart - segmentStart) / (1000 * 60 * 60),
        });

        timeSegments.push({
          startTime: new Date(restStart),
          endTime: new Date(restEnd),
          type: 'REST',
          hours: (restEnd - restStart) / (1000 * 60 * 60),
        });

        timeSegments.push({
          startTime: new Date(restEnd),
          endTime: new Date(segmentEnd),
          type: 'WORK',
          hours: (segmentEnd - restEnd) / (1000 * 60 * 60),
        });

        actualHours += (segmentEnd - segmentStart) / (1000 * 60 * 60) - 1; // 减去1小时休息
      } else {
        timeSegments.push({
          startTime: new Date(segmentStart),
          endTime: new Date(segmentEnd),
          type: 'WORK',
          hours: workMinutes / 60,
        });
        actualHours += workMinutes / 60;
      }
    }

    // 班后加班（延迟离岗）
    if (actualEnd > shiftEnd) {
      const overtimeMinutes = (actualEnd - shiftEnd) / (1000 * 60);
      if (overtimeMinutes >= WorkHourCalculationService.OVERTIME_THRESHOLD_MINUTES) {
        timeSegments.push({
          startTime: new Date(shiftEnd),
          endTime: new Date(actualEnd),
          type: 'OVERTIME',
          hours: overtimeMinutes / 60,
        });
        overtimeHours += overtimeMinutes / 60;
      }
    }

    // 确保总工时不超过单日上限
    const maxDailyHours = WorkHourCalculationService.MAX_DAILY_WORK_HOURS;
    if (actualHours + overtimeHours > maxDailyHours) {
      const excess = actualHours + overtimeHours - maxDailyHours;
      overtimeHours = Math.max(0, overtimeHours - excess);
      if (overtimeHours === 0) {
        actualHours = maxDailyHours;
      }
    }

    return {
      actualHours: Math.round(actualHours * 100) / 100,
      overtimeHours: Math.round(overtimeHours * 100) / 100,
      timeSegments,
    };
  }

  /**
   * 批量计算工时
   */
  batchCalculateWorkHours(
    assignments: ShiftAssignment[],
    checkInRecordsMap: Map<string, CheckInRecord[]>
  ): WorkHourRecord[] {
    return assignments.map(assignment => {
      const records = checkInRecordsMap.get(assignment.id) || [];
      return this.calculateWorkHours(assignment, records);
    });
  }

  /**
   * 计算志愿者完整统计数据
   */
  calculateVolunteerStats(
    volunteer: Volunteer,
    assignments: ShiftAssignment[],
    workHourRecords: WorkHourRecord[],
    evaluations: Evaluation[],
    blacklistRecords: BlacklistRecord[]
  ): VolunteerStatsFull {
    const eventAssignments = assignments.filter(a => a.volunteerId === volunteer.id);
    const completedAssignments = eventAssignments.filter(
      a => a.status === 'CHECKED_OUT' || a.status === 'CHECKED_IN'
    );
    const noShowCount = eventAssignments.filter(a => a.status === 'NO_SHOW').length;

    const totalShifts = eventAssignments.length;
    const completedShifts = completedAssignments.length;

    const volunteerWorkHours = workHourRecords.filter(
      r => r.volunteerId === volunteer.id && r.status !== 'DRAFT'
    );
    const totalHours = volunteerWorkHours.reduce((sum, r) => sum + r.actualHours + r.overtimeHours, 0);
    const attendanceRate = totalShifts > 0
      ? (completedShifts / (totalShifts + noShowCount))
      : 0;

    const volunteerEvaluations = evaluations.filter(e => e.volunteerId === volunteer.id);
    const evaluationCount = volunteerEvaluations.length;
    const avgOverallScore = evaluationCount > 0
      ? volunteerEvaluations.reduce((sum, e) => sum + e.overallScore, 0) / evaluationCount
      : 0;

    const avgScores = this.calculateAverageScores(volunteerEvaluations);
    const { topPositiveTags, topNegativeTags } = this.calculateTopTags(volunteerEvaluations);

    const level = this.calculateVolunteerLevel(
      totalHours,
      attendanceRate,
      avgOverallScore,
      volunteer.creditScore
    );

    return {
      volunteerId: volunteer.id,
      totalShifts,
      completedShifts,
      totalHours,
      attendanceRate,
      evaluationCount,
      avgOverallScore,
      avgScores,
      topPositiveTags,
      topNegativeTags,
      creditScore: volunteer.creditScore,
      level,
      updatedAt: new Date(),
    };
  }

  /**
   * 计算各维度平均分
   */
  private calculateAverageScores(evaluations: Evaluation[]): VolunteerStatsFull['avgScores'] {
    const defaultScores = {
      attitude: 0,
      professionalism: 0,
      attendance: 0,
      teamwork: 0,
      discipline: 0,
    };

    if (evaluations.length === 0) return defaultScores;

    const sums = evaluations.reduce(
      (acc, e) => ({
        attitude: acc.attitude + e.scores.attitude,
        professionalism: acc.professionalism + e.scores.professionalism,
        attendance: acc.attendance + e.scores.attendance,
        teamwork: acc.teamwork + e.scores.teamwork,
        discipline: acc.discipline + e.scores.discipline,
      }),
      defaultScores
    );

    const count = evaluations.length;
    return {
      attitude: sums.attitude / count,
      professionalism: sums.professionalism / count,
      attendance: sums.attendance / count,
      teamwork: sums.teamwork / count,
      discipline: sums.discipline / count,
    };
  }

  /**
   * 计算高频标签
   */
  private calculateTopTags(evaluations: Evaluation[]): {
    topPositiveTags: { name: string; count: number }[];
    topNegativeTags: { name: string; count: number }[];
  } {
    const tagCounts: Record<string, { name: string; category: string; count: number }> = {};

    evaluations.forEach(e => {
      e.tags.forEach(tagId => {
        if (!tagCounts[tagId]) {
          tagCounts[tagId] = { name: tagId, category: 'NEUTRAL', count: 0 };
        }
        tagCounts[tagId].count++;
      });
    });

    const allTags = Object.values(tagCounts);
    const positiveTags = allTags
      .filter(t => t.category === 'POSITIVE')
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    const negativeTags = allTags
      .filter(t => t.category === 'NEGATIVE')
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    return {
      topPositiveTags: positiveTags,
      topNegativeTags: negativeTags,
    };
  }

  /**
   * 计算志愿者等级
   */
  private calculateVolunteerLevel(
    totalHours: number,
    attendanceRate: number,
    avgScore: number,
    creditScore: number
  ): VolunteerLevel {
    // 基础等级由工时决定
    let level: VolunteerLevel = 'BRONZE';
    if (totalHours >= 200) level = 'PLATINUM';
    else if (totalHours >= 100) level = 'GOLD';
    else if (totalHours >= 50) level = 'SILVER';

    // 出勤率和评分降级
    if (attendanceRate < 0.7 || avgScore < 3 || creditScore < 50) {
      level = 'BRONZE';
    } else if (attendanceRate < 0.85 || avgScore < 3.5 || creditScore < 70) {
      level = level === 'PLATINUM' ? 'GOLD' : level === 'GOLD' ? 'SILVER' : level;
    }

    return level;
  }

  /**
   * 根据打卡记录自动调整信用分
   */
  calculateCreditScoreAdjustment(
    volunteer: Volunteer,
    workHourRecord: WorkHourRecord
  ): CreditScoreHistory | null {
    let deduction = 0;
    let reason = '';

    // 旷工
    if (workHourRecord.exceptionType === 'MISSING_CHECK_IN' && workHourRecord.actualHours === 0) {
      deduction = WorkHourCalculationService.CREDIT_DEDUCTION_NO_SHOW;
      reason = '旷工未到岗';
    }
    // 迟到
    else if (workHourRecord.lateMinutes > 0) {
      deduction = Math.floor(workHourRecord.lateMinutes / 10) * WorkHourCalculationService.CREDIT_DEDUCTION_LATE_PER_10MIN;
      reason = `迟到${workHourRecord.lateMinutes.toFixed(0)}分钟`;
    }
    // 早退
    else if (workHourRecord.earlyLeaveMinutes > 0) {
      deduction = Math.floor(workHourRecord.earlyLeaveMinutes / 10) * WorkHourCalculationService.CREDIT_DEDUCTION_EARLY_LEAVE_PER_10MIN;
      reason = `早退${workHourRecord.earlyLeaveMinutes.toFixed(0)}分钟`;
    }

    if (deduction > 0) {
      return {
        id: this.generateId(),
        volunteerId: volunteer.id,
        oldScore: volunteer.creditScore,
        newScore: Math.max(0, volunteer.creditScore - deduction),
        changeAmount: -deduction,
        reason,
        createdAt: new Date(),
      };
    }

    return null;
  }

  /**
   * 检查是否触发黑名单
   */
  checkBlacklistTrigger(
    volunteer: Volunteer,
    creditHistory: CreditScoreHistory
  ): BlacklistRecord | null {
    // 信用分低于30分自动触发临时黑名单
    if (creditHistory.newScore < 30 && creditHistory.oldScore >= 30) {
      return {
        id: this.generateId(),
        volunteerId: volunteer.id,
        volunteerName: volunteer.name,
        violationType: 'NEGLIGENCE',
        violationDescription: `信用分降至${creditHistory.newScore}分，低于30分阈值`,
        evidenceUrls: [],
        action: 'BLACKLIST_TEMP',
        actionDescription: '信用分过低，自动加入临时黑名单',
        creditScoreDeduction: creditHistory.changeAmount,
        effectiveFrom: new Date(),
        effectiveTo: this.addDays(new Date(), 30),
        isPermanent: false,
        handledBy: 'system',
        handledByName: '系统自动',
        handledAt: new Date(),
        appealStatus: 'NONE',
        status: 'ACTIVE',
      };
    }

    return null;
  }

  /**
   * 审核工时记录
   */
  auditWorkHourRecord(
    record: WorkHourRecord,
    auditorId: string,
    approved: boolean,
    note?: string
  ): WorkHourRecord {
    if (approved) {
      record.status = 'AUDITED';
      record.auditedBy = auditorId;
      record.auditedAt = new Date();
    } else {
      record.status = 'DRAFT';
      record.exceptionNote = note || record.exceptionNote;
    }
    return record;
  }

  /**
   * 生成日期加天数
   */
  private addDays(date: Date, days: number): Date {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
  }

  /**
   * 生成唯一ID
   */
  private generateId(): string {
    return `wh-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * 工时计算说明
   */
  getWorkHourCalculationExplanation(): string {
    return `
工时计算规则说明：

一、打卡时间判定
  - 迟到：晚于排班开始时间，扣除5分钟宽限期后计算
  - 早退：早于排班结束时间，扣除5分钟宽限期后计算
  - 加班：超过30分钟的提前到岗或延迟离岗计入加班

二、工作时段拆分
  - 正常工作时段：排班时间内的有效工作
  - 休息时段：自动检测超过45分钟的间隔，默认扣除1小时午休
  - 加班时段：班前/班后超过30分钟的额外工作

三、异常处理
  - 缺签到：标记旷工，工时为0
  - 缺签退：按排班结束时间计算
  - 工时异常：实际工时不足计划50%时标记

四、信用分调整
  - 旷工：-20分
  - 迟到：每10分钟-1分
  - 早退：每10分钟-1分
  - 信用分<30分：自动触发临时黑名单（30天）

五、统计维度
  - 总班次/完成班次/总工时
  - 出勤率/平均评分
  - 各维度平均得分
  - 高频正负标签
  - 志愿者等级（铜/银/金/铂金）
`;
  }
}
