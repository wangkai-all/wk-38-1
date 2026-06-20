import {
  Shift,
  ShiftAssignment,
  Conflict,
  ConflictCheckResult,
  ConflictType,
  ConflictSeverity,
  Venue,
} from '../types';

/**
 * 排班冲突检测服务
 * 负责检测志愿者排班中的各种冲突，包括：
 * 1. 时间重叠冲突
 * 2. 跨馆区通勤冲突
 * 3. 连续班次疲劳冲突
 * 4. 休息时间不足冲突
 * 5. 单日工时超限冲突
 */
export class ConflictDetectionService {
  private venueCommuteMatrix: Map<string, number>;

  constructor() {
    this.venueCommuteMatrix = new Map();
  }

  /**
   * 设置馆区通勤矩阵
   * @param matrix 馆区间通勤时间（分钟）
   */
  setVenueCommuteMatrix(venues: Venue[], commuteTimes: { from: string; to: string; minutes: number }[]): void {
    commuteTimes.forEach(({ from, to, minutes }) => {
      this.venueCommuteMatrix.set(`${from}-${to}`, minutes);
      this.venueCommuteMatrix.set(`${to}-${from}`, minutes);
    });
  }

  /**
   * 获取两个馆区间的通勤时间
   */
  private getCommuteTime(venueId1: string, venueId2: string): number {
    const key = `${venueId1}-${venueId2}`;
    return this.venueCommuteMatrix.get(key) || 30;
  }

  /**
   * 检测志愿者排班冲突
   * @param volunteerId 志愿者ID
   * @param newShift 新排班
   * @param existingAssignments 已有排班
   * @returns 冲突检测结果
   */
  checkShiftConflicts(
    volunteerId: string,
    newShift: Shift,
    existingAssignments: ShiftAssignment[]
  ): ConflictCheckResult {
    const conflicts: Conflict[] = [];
    const existingShifts = existingAssignments
      .filter(a => a.status !== 'CANCELLED' && a.status !== 'SUBSTITUTED')
      .map(a => a.shift!)
      .filter(Boolean);

    for (const existingShift of existingShifts) {
      // 1. 时间重叠检测（严重冲突）
      const timeConflict = this.checkTimeOverlap(newShift, existingShift);
      if (timeConflict) {
        conflicts.push(timeConflict);
        continue;
      }

      // 2. 跨馆区通勤检测
      if (newShift.venueId !== existingShift.venueId) {
        const commuteConflict = this.checkVenueCommute(newShift, existingShift);
        if (commuteConflict) {
          conflicts.push(commuteConflict);
        }
      }

      // 3. 休息时间检测
      const restConflict = this.checkRestTime(newShift, existingShift);
      if (restConflict) {
        conflicts.push(restConflict);
      }
    }

    // 4. 连续班次疲劳检测
    const fatigueConflict = this.checkContinuousFatigue(volunteerId, newShift, existingShifts);
    if (fatigueConflict) {
      conflicts.push(fatigueConflict);
    }

    // 5. 单日工时超限检测
    const dailyHoursConflict = this.checkDailyHours(volunteerId, newShift, existingAssignments);
    if (dailyHoursConflict) {
      conflicts.push(dailyHoursConflict);
    }

    return {
      hasConflict: conflicts.length > 0,
      conflicts: this.sortConflictsBySeverity(conflicts),
    };
  }

  /**
   * 按严重程度排序冲突
   */
  private sortConflictsBySeverity(conflicts: Conflict[]): Conflict[] {
    const severityOrder: Record<ConflictSeverity, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    return conflicts.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  }

  /**
   * 检测时间重叠
   */
  checkTimeOverlap(shift1: Shift, shift2: Shift): Conflict | null {
    const overlapStart = Math.max(shift1.startTime.getTime(), shift2.startTime.getTime());
    const overlapEnd = Math.min(shift1.endTime.getTime(), shift2.endTime.getTime());
    const overlapMinutes = Math.max(0, (overlapEnd - overlapStart) / (1000 * 60));

    if (overlapMinutes > 0) {
      return {
        type: 'TIME_OVERLAP',
        severity: 'HIGH',
        message: `与班次「${shift2.name}」时间重叠 ${overlapMinutes.toFixed(0)} 分钟`,
        details: {
          shift1: shift1.id,
          shift2: shift2.id,
          overlapMinutes,
        },
      };
    }
    return null;
  }

  /**
   * 检测跨馆区通勤时间是否足够
   * 核心逻辑：同一志愿者跨馆区的两个相邻班次，间隔时间必须大于通勤时间+缓冲时间
   */
  checkVenueCommute(shift1: Shift, shift2: Shift): Conflict | null {
    // 确定哪个班次在前
    const [earlierShift, laterShift] = shift1.startTime < shift2.startTime
      ? [shift1, shift2]
      : [shift2, shift1];

    // 计算间隔时间
    const gapMinutes = (laterShift.startTime.getTime() - earlierShift.endTime.getTime()) / (1000 * 60);

    // 如果间隔超过4小时，不检测通勤（志愿者有足够时间休息）
    if (gapMinutes > 240) {
      return null;
    }

    // 获取通勤时间
    const commuteTime = this.getCommuteTime(earlierShift.venueId, laterShift.venueId);

    // 预留缓冲时间（5分钟）
    const bufferTime = 5;
    const requiredTime = commuteTime + bufferTime;

    if (gapMinutes < requiredTime) {
      return {
        type: 'VENUE_COMMUTE',
        severity: 'MEDIUM',
        message: `从馆区 ${earlierShift.venueId} 到 ${laterShift.venueId} 需要 ${commuteTime} 分钟，间隔仅 ${gapMinutes.toFixed(0)} 分钟，可能赶不上下一班次`,
        details: {
          shift1: earlierShift.id,
          shift2: laterShift.id,
          commuteTime,
          availableTime: gapMinutes,
        },
      };
    }
    return null;
  }

  /**
   * 检测休息时间是否足够
   */
  checkRestTime(shift1: Shift, shift2: Shift): Conflict | null {
    const dayDiff = Math.abs(shift1.date.getDate() - shift2.date.getDate());

    // 跨天班次需要至少10小时休息
    if (dayDiff === 1 || (dayDiff === 0 && this.isOvernightShift(shift1, shift2))) {
      const [earlierShift, laterShift] = shift1.startTime < shift2.startTime
        ? [shift1, shift2]
        : [shift2, shift1];

      const restHours = (laterShift.startTime.getTime() - earlierShift.endTime.getTime()) / (1000 * 60 * 60);
      const minRestHours = 10;

      if (restHours < minRestHours) {
        return {
          type: 'REST_INSUFFICIENT',
          severity: 'LOW',
          message: `休息时间不足 ${minRestHours} 小时（实际 ${restHours.toFixed(1)} 小时），请注意休息`,
          details: {
            shift1: earlierShift.id,
            shift2: laterShift.id,
          },
        };
      }
    }
    return null;
  }

  /**
   * 判断是否为跨夜班次
   */
  private isOvernightShift(shift1: Shift, shift2: Shift): boolean {
    const [earlierShift, laterShift] = shift1.startTime < shift2.startTime
      ? [shift1, shift2]
      : [shift2, shift1];

    const earlierEndHour = earlierShift.endTime.getHours();
    const laterStartHour = laterShift.startTime.getHours();

    return earlierEndHour >= 22 && laterStartHour <= 10;
  }

  /**
   * 检测连续班次疲劳
   */
  checkContinuousFatigue(
    volunteerId: string,
    newShift: Shift,
    existingShifts: Shift[]
  ): Conflict | null {
    const maxContinuousShifts = newShift.maxContinuousShifts || 2;

    // 获取同一天的所有班次（包括新班次）
    const sameDayShifts = [...existingShifts, newShift].filter(
      s => s.date.toDateString() === newShift.date.toDateString()
    );

    // 按开始时间排序
    sameDayShifts.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

    // 计算连续班次
    let continuousCount = 1;
    let maxContinuous = 1;

    for (let i = 1; i < sameDayShifts.length; i++) {
      const prev = sameDayShifts[i - 1];
      const curr = sameDayShifts[i];
      const gap = (curr.startTime.getTime() - prev.endTime.getTime()) / (1000 * 60);

      if (gap <= 60) {
        continuousCount++;
        maxContinuous = Math.max(maxContinuous, continuousCount);
      } else {
        continuousCount = 1;
      }
    }

    if (maxContinuous > maxContinuousShifts) {
      return {
        type: 'CONTINUOUS_FATIGUE',
        severity: 'MEDIUM',
        message: `连续排班 ${maxContinuous} 个班次，超过最大允许 ${maxContinuousShifts} 个，可能导致疲劳`,
        details: {
          shift1: newShift.id,
        },
      };
    }
    return null;
  }

  /**
   * 检测单日工时超限
   */
  checkDailyHours(
    volunteerId: string,
    newShift: Shift,
    existingAssignments: ShiftAssignment[]
  ): Conflict | null {
    const maxDailyHours = 8;

    // 计算当天已有工时
    const existingHours = existingAssignments
      .filter(a =>
        a.shift?.date.toDateString() === newShift.date.toDateString() &&
        a.status !== 'CANCELLED' &&
        a.status !== 'SUBSTITUTED'
      )
      .reduce((sum, a) => sum + (a.shift?.duration || 0) / 60, 0);

    const newShiftHours = newShift.duration / 60;
    const totalHours = existingHours + newShiftHours;

    if (totalHours > maxDailyHours) {
      return {
        type: 'DAILY_HOURS_EXCEEDED',
        severity: 'LOW',
        message: `当日排班工时 ${totalHours.toFixed(1)} 小时，超过最大允许 ${maxDailyHours} 小时`,
        details: {
          shift1: newShift.id,
        },
      };
    }
    return null;
  }

  /**
   * 批量检测冲突（用于自动排班）
   */
  batchCheckConflicts(
    volunteerId: string,
    newShifts: Shift[],
    existingAssignments: ShiftAssignment[]
  ): Map<string, ConflictCheckResult> {
    const results = new Map<string, ConflictCheckResult>();
    let currentAssignments = [...existingAssignments];

    for (const shift of newShifts) {
      const result = this.checkShiftConflicts(volunteerId, shift, currentAssignments);
      results.set(shift.id, result);

      if (!result.hasConflict || result.conflicts.every(c => c.severity === 'LOW')) {
        // 如果没有严重冲突，将此班次加入已有排班，继续检测下一个
        currentAssignments.push({
          id: `temp-${shift.id}`,
          shiftId: shift.id,
          shift,
          volunteerId,
          positionId: shift.positionId,
          venueId: shift.venueId,
          source: 'AUTO',
          status: 'PENDING',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }
    }

    return results;
  }

  /**
   * 获取冲突严重程度的文字描述
   */
  getSeverityText(severity: ConflictSeverity): string {
    const texts: Record<ConflictSeverity, string> = {
      HIGH: '🔴 严重冲突',
      MEDIUM: '🟠 中等冲突',
      LOW: '🟡 轻微提示',
    };
    return texts[severity];
  }

  /**
   * 获取冲突类型的文字描述
   */
  getConflictTypeText(type: ConflictType): string {
    const texts: Record<ConflictType, string> = {
      TIME_OVERLAP: '时间重叠',
      VENUE_COMMUTE: '跨馆区通勤',
      CONTINUOUS_FATIGUE: '连续班次疲劳',
      REST_INSUFFICIENT: '休息时间不足',
      DAILY_HOURS_EXCEEDED: '单日工时超限',
    };
    return texts[type];
  }

  /**
   * 判断是否可以强制排班（只有中等及以下冲突可以强制）
   */
  canForceAssign(conflicts: Conflict[]): boolean {
    return !conflicts.some(c => c.severity === 'HIGH');
  }

  /**
   * 跨馆区冲突特殊说明
   * 
   * 跨馆区冲突是大型会展排班的核心难点，本系统通过以下机制处理：
   * 
   * 1. 通勤矩阵：预先配置各馆区间的通勤时间（含步行、接驳车）
   * 2. 动态计算：根据两个班次的时间间隔和馆区位置动态计算
   * 3. 分级处理：
   *    - 间隔时间 ≥ 通勤时间 + 5分钟缓冲：无冲突
   *    - 间隔时间 < 通勤时间 + 5分钟：中等冲突，可强制排班
   *    - 时间完全重叠：严重冲突，禁止排班
   * 
   * 4. 特例处理：
   *    - 间隔超过4小时：不检测通勤（志愿者有足够时间休息）
   *    - 同一馆区：不检测通勤
   *    - 班次设置 allowCrossVenue=true：降低通勤要求
   * 
   * 5. 替补链中的跨馆区：
   *    - 紧急替补时可放宽通勤要求
   *    - 但会在通知中明确提示志愿者
   */
  getCrossVenueConflictExplanation(): string {
    return `
跨馆区班次冲突处理说明：

1. 冲突检测逻辑：
   - 预先配置各馆区间通勤时间矩阵
   - 班次间隔时间 < 通勤时间 + 5分钟缓冲 → 标记冲突
   - 间隔超过4小时不检测（视为有足够休息）

2. 冲突级别：
   - 🔴 严重：时间完全重叠 → 禁止排班
   - 🟠 中等：通勤时间不足 → 可强制排班（需志愿者确认）
   - 🟡 轻微：仅作提示

3. 替补链中的跨馆区：
   - 紧急情况可放宽要求
   - 通知中明确提示通勤风险
   - 志愿者确认后生效

4. 优化建议：
   - 尽量将同一志愿者安排在同一馆区
   - 跨馆区班次之间预留充足时间
   - 为志愿者提供接驳车交通保障
`;
  }
}
