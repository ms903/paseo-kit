import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

const en = {
  title: "Formula display",
  preview: "Formula preview",
  tablePreview: "Table formula preview",
  tableCell: "Table cell",
  size: "Formula size",
  tables: "Typeset formulas in tables",
} as const;

const zh: Record<keyof typeof en, string> = {
  title: "公式显示",
  preview: "公式预览",
  tablePreview: "表格公式预览",
  tableCell: "表格单元格",
  size: "公式字号",
  tables: "排版表格中的公式",
};

export const messages = typeof defineTranslations === "function"
  ? defineTranslations({ resources: { en, "zh-CN": zh } })
  : null;

export type FormulaKey = keyof typeof en;

export const useFormulaLabels: () => { t: (key: FormulaKey) => string } =
  messages && typeof useTranslation === "function"
    ? () => useTranslation(messages)
    : () => ({ t: (key) => en[key] });
