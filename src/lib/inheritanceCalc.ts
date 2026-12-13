// Client-side port of the pure zakat/inheritance calculators from
// server/islamicExtendedTools.ts so the static (GitHub Pages) deployment
// works without the local backend. Keep formulas in sync with the server.

export function computeInheritanceShares(args: Record<string, unknown>) {
  const grossEstate = Math.max(0, Number(args.estateValue || 0));
  const debts = Math.max(0, Number(args.debtsOwed || 0));
  const afterDebts = Math.max(0, grossEstate - debts);
  const rawWasiyyah = Math.max(0, Number(args.wasiyyah || 0));
  const maxWasiyyah = afterDebts / 3;
  const appliedWasiyyah = Math.min(rawWasiyyah, maxWasiyyah);
  const netEstate = Math.max(0, afterDebts - appliedWasiyyah);

  const husband = Boolean(args.husband);
  const wifeCount = Math.max(0, Math.min(4, Math.floor(Number(args.wifeCount || 0))));
  const sons = Math.max(0, Math.floor(Number(args.sons || 0)));
  const daughters = Math.max(0, Math.floor(Number(args.daughters || 0)));
  const father = Boolean(args.father);
  const mother = Boolean(args.mother);
  const fullBrothers = Math.max(0, Math.floor(Number(args.fullBrothers || 0)));
  const fullSisters = Math.max(0, Math.floor(Number(args.fullSisters || 0)));
  const maternalSiblings = Math.max(0, Math.floor(Number(args.maternalSiblings || 0)));

  const hasDescendants = sons > 0 || daughters > 0;
  const hasMaleDescendant = sons > 0;
  const totalSiblings = fullBrothers + fullSisters + maternalSiblings;

  type ShareItem = {
    heir: string;
    count: number;
    type: 'فرض' | 'تعصيب' | 'فرض + تعصيب' | 'محجوب';
    fractionNum: number;
    fractionDen: number;
    percentage: number;
    amount: number;
    note?: string;
  };

  // Use base 2400 common denominator for crisp exact arithmetic
  const BASE = 2400;
  const shares: Array<{
    heir: string;
    count: number;
    units: number;
    isSpouse?: boolean;
    asabahWeight?: number;
    fixedDesc?: string;
    blockedReason?: string;
  }> = [];

  if (husband) {
    const units = hasDescendants ? BASE / 4 : BASE / 2;
    shares.push({
      heir: 'الزوج',
      count: 1,
      units,
      isSpouse: true,
      fixedDesc: hasDescendants ? '1/4 (لوجود الفرع الوارث)' : '1/2 (لعدم وجود الفرع الوارث)',
    });
  } else if (wifeCount > 0) {
    const units = hasDescendants ? BASE / 8 : BASE / 4;
    shares.push({
      heir: wifeCount > 1 ? `الزوجات (${wifeCount})` : 'الزوجة',
      count: wifeCount,
      units,
      isSpouse: true,
      fixedDesc: hasDescendants ? '1/8 (لوجود الفرع الوارث)' : '1/4 (لعدم وجود الفرع الوارث)',
    });
  }

  // Umariyyatayn special case check: only Spouse + Father + Mother (no descendants, siblings < 2)
  const isUmariyyah =
    (husband || wifeCount > 0) &&
    father &&
    mother &&
    !hasDescendants &&
    totalSiblings === 0;

  if (mother) {
    if (isUmariyyah) {
      const spouseUnits = shares.reduce((s, x) => s + (x.isSpouse ? x.units : 0), 0);
      const remainder = BASE - spouseUnits;
      shares.push({
        heir: 'الأم',
        count: 1,
        units: remainder / 3,
        fixedDesc: '1/3 الباقي بعد فرض أحد الزوجين (المسألة العمرية)',
      });
    } else if (hasDescendants || totalSiblings >= 2) {
      shares.push({
        heir: 'الأم',
        count: 1,
        units: BASE / 6,
        fixedDesc: '1/6 (لوجود الفرع الوارث أو جمع من الإخوة)',
      });
    } else {
      shares.push({
        heir: 'الأم',
        count: 1,
        units: BASE / 3,
        fixedDesc: '1/3 (لعدم الفرع الوارث وجمع الإخوة)',
      });
    }
  }

  if (father) {
    if (hasMaleDescendant) {
      shares.push({
        heir: 'الأب',
        count: 1,
        units: BASE / 6,
        fixedDesc: '1/6 فرضاً (لوجود الابن)',
      });
    } else if (daughters > 0) {
      shares.push({
        heir: 'الأب',
        count: 1,
        units: BASE / 6,
        asabahWeight: 1,
        fixedDesc: '1/6 فرضاً + الباقي تعصيباً إن وجد',
      });
    } else {
      shares.push({
        heir: 'الأب',
        count: 1,
        units: 0,
        asabahWeight: 1,
        fixedDesc: 'عصبة بالنفس (يأخذ الباقي)',
      });
    }
  }

  if (sons > 0) {
    const totalWeight = sons * 2 + daughters;
    shares.push({
      heir: sons > 1 ? `الأبناء (${sons})` : 'الابن',
      count: sons,
      units: 0,
      asabahWeight: (sons * 2) / totalWeight,
      fixedDesc: daughters > 0 ? 'تعصيب بالغير للذكر مثل حظ الأنثيين' : 'تعصيب بالنفس بالتساوي',
    });
    if (daughters > 0) {
      shares.push({
        heir: daughters > 1 ? `البنات (${daughters})` : 'البنت',
        count: daughters,
        units: 0,
        asabahWeight: daughters / totalWeight,
        fixedDesc: 'تعصيب بالغير مع الابن',
      });
    }
  } else if (daughters > 0) {
    const units = daughters === 1 ? BASE / 2 : (BASE * 2) / 3;
    shares.push({
      heir: daughters > 1 ? `البنات (${daughters})` : 'البنت',
      count: daughters,
      units,
      fixedDesc: daughters === 1 ? '1/2 فرضاً (بنت واحدة)' : '2/3 فرضاً (بنتان فأكثر)',
    });
  }

  // Siblings
  const siblingsBlockedBy = father ? 'الأب' : hasMaleDescendant ? 'الابن' : '';
  if (maternalSiblings > 0) {
    if (father || hasDescendants) {
      shares.push({
        heir: `الإخوة لأم (${maternalSiblings})`,
        count: maternalSiblings,
        units: 0,
        blockedReason: `محجوب بوجود ${father ? 'الأب' : 'الفرع الوارث'}`,
      });
    } else {
      shares.push({
        heir: maternalSiblings === 1 ? 'أخ/أخت لأم' : `الإخوة لأم (${maternalSiblings})`,
        count: maternalSiblings,
        units: maternalSiblings === 1 ? BASE / 6 : BASE / 3,
        fixedDesc: maternalSiblings === 1 ? '1/6 (كلالة)' : '1/3 بالتساوي بينهم',
      });
    }
  }

  if (fullBrothers > 0 || fullSisters > 0) {
    if (siblingsBlockedBy) {
      shares.push({
        heir: `الإخوة والأخوات الأشقاء (${fullBrothers + fullSisters})`,
        count: fullBrothers + fullSisters,
        units: 0,
        blockedReason: `محجوب بوجود ${siblingsBlockedBy}`,
      });
    } else if (fullBrothers > 0) {
      const w = fullBrothers * 2 + fullSisters;
      if (fullBrothers > 0) {
        shares.push({
          heir: fullBrothers > 1 ? `الإخوة الأشقاء (${fullBrothers})` : 'الأخ الشقيق',
          count: fullBrothers,
          units: 0,
          asabahWeight: (fullBrothers * 2) / w,
          fixedDesc: fullSisters > 0 ? 'تعصيب بالغير (للذكر مثل حظ الأنثيين)' : 'تعصيب بالنفس',
        });
      }
      if (fullSisters > 0) {
        shares.push({
          heir: fullSisters > 1 ? `الأخوات الشقيقات (${fullSisters})` : 'الأخت الشقيقة',
          count: fullSisters,
          units: 0,
          asabahWeight: fullSisters / w,
          fixedDesc: 'تعصيب بالغير مع الأخ الشقيق',
        });
      }
    } else if (fullSisters > 0) {
      if (daughters > 0) {
        // Sisters become Asabah ma'al Ghayr with daughters
        shares.push({
          heir: fullSisters > 1 ? `الأخوات الشقيقات (${fullSisters})` : 'الأخت الشقيقة',
          count: fullSisters,
          units: 0,
          asabahWeight: 1,
          fixedDesc: 'عصبة مع الغير (مع البنات)',
        });
      } else {
        shares.push({
          heir: fullSisters > 1 ? `الأخوات الشقيقات (${fullSisters})` : 'الأخت الشقيقة',
          count: fullSisters,
          units: fullSisters === 1 ? BASE / 2 : (BASE * 2) / 3,
          fixedDesc: fullSisters === 1 ? '1/2 فرضاً (كلالة)' : '2/3 فرضاً (كلالة)',
        });
      }
    }
  }

  const totalFixedUnits = shares.reduce((acc, s) => acc + s.units, 0);
  const asabahHeirs = shares.filter((s) => (s.asabahWeight || 0) > 0);
  let caseNote = 'مسألة عادلة';
  let divisor = BASE;

  if (totalFixedUnits > BASE) {
    // Awl (العول)
    divisor = totalFixedUnits;
    caseNote = `عول المسألة (زادت الفروض من 100% إلى ${((totalFixedUnits / BASE) * 100).toFixed(1)}% فتنقص الأنصبة بنسبة العول)`;
  } else if (totalFixedUnits < BASE) {
    const remainder = BASE - totalFixedUnits;
    if (asabahHeirs.length > 0) {
      const totalW = asabahHeirs.reduce((acc, s) => acc + (s.asabahWeight || 0), 0);
      for (const ah of asabahHeirs) {
        ah.units += remainder * ((ah.asabahWeight || 0) / totalW);
      }
      caseNote = 'مسألة بالتعصيب (استغرق أصحاب الفروض والعصبة كامل التركة)';
    } else {
      // Radd (الرد) on non-spouse fixed heirs
      const nonSpouseFixed = shares.filter((s) => !s.isSpouse && s.units > 0);
      const nonSpouseUnits = nonSpouseFixed.reduce((acc, s) => acc + s.units, 0);
      if (nonSpouseUnits > 0) {
        for (const rHeir of nonSpouseFixed) {
          rHeir.units += remainder * (rHeir.units / nonSpouseUnits);
        }
        caseNote = 'مسألة فيها ردّ على ذوي الفروض النسبية (دون الزوجين)';
      } else {
        caseNote = 'يوجد باقٍ من التركة يُردّ إلى ذوي الأرحام أو بيت المال';
      }
    }
  }

  const distribution: ShareItem[] = shares.map((s) => {
    if (s.blockedReason) {
      return {
        heir: s.heir,
        count: s.count,
        type: 'محجوب',
        fractionNum: 0,
        fractionDen: 1,
        percentage: 0,
        amount: 0,
        note: s.blockedReason,
      };
    }
    const ratio = s.units / divisor;
    const type: ShareItem['type'] =
      s.asabahWeight && s.fixedDesc?.includes('فرضاً +') ? 'فرض + تعصيب' : s.asabahWeight ? 'تعصيب' : 'فرض';
    return {
      heir: s.heir,
      count: s.count,
      type,
      fractionNum: Number(s.units.toFixed(2)),
      fractionDen: Number(divisor.toFixed(2)),
      percentage: Number((ratio * 100).toFixed(2)),
      amount: Number((netEstate * ratio).toFixed(2)),
      note: s.fixedDesc,
    };
  });

  return {
    grossEstate,
    debts,
    appliedWasiyyah: Number(appliedWasiyyah.toFixed(2)),
    wasiyyahNote: rawWasiyyah > maxWasiyyah ? 'تم تقليص الوصية للحد الشرعي الأقصى (الثلث) إلا إذا أجازها الورثة.' : undefined,
    netEstate: Number(netEstate.toFixed(2)),
    caseNote,
    distribution,
  };
}

export function calculateZakat(args: Record<string, unknown>) {
  const cash = Math.max(0, Number(args.cashAmount || 0));
  const goldGrams = Math.max(0, Number(args.goldGrams || 0));
  const silverGrams = Math.max(0, Number(args.silverGrams || 0));
  const tradeInventory = Math.max(0, Number(args.tradeInventory || 0));
  const investmentsValue = Math.max(0, Number(args.investmentsValue || 0));
  const debts = Math.max(0, Number(args.debtsOwed || 0));
  const goldPrice = Math.max(0, Number(args.goldPricePerGram || 0));
  const silverPrice = Math.max(0, Number(args.silverPricePerGram || 0));

  const goldNisabGrams = 85;
  const silverNisabGrams = 595;
  const goldValue = goldGrams * goldPrice;
  const silverValue = silverGrams * silverPrice;
  const totalZakatableWealth = Math.max(0, cash + goldValue + silverValue + tradeInventory + investmentsValue - debts);

  const std = String(args.nisabStandard || (silverPrice > 0 ? 'silver' : 'gold')).toLowerCase();
  const nisabThreshold =
    std === 'silver' && silverPrice > 0
      ? silverNisabGrams * silverPrice
      : goldPrice > 0
      ? goldNisabGrams * goldPrice
      : null;

  const meetsNisab =
    nisabThreshold !== null
      ? totalZakatableWealth >= nisabThreshold
      : goldGrams >= goldNisabGrams || silverGrams >= silverNisabGrams;

  const zakatDue = meetsNisab ? Number((totalZakatableWealth * 0.025).toFixed(2)) : 0;

  return {
    ok: true,
    calculationType: 'zakat',
    goldNisabGrams,
    silverNisabGrams,
    nisabStandard: std,
    nisabThresholdValue: nisabThreshold,
    totalZakatableWealth: Number(totalZakatableWealth.toFixed(2)),
    meetsNisab,
    zakatRate: '2.5% (ربع العشر)',
    zakatDue,
    zakatFitrPerPerson: 'صاع واحد (≈ 2.5–3 كجم من غالب قوت البلد)',
    needsMetalPriceToConvertCurrency: nisabThreshold === null && cash + tradeInventory + investmentsValue > 0,
  };
}
