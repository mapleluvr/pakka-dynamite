import { useEffect, useRef, useState } from "react";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";
import { sourcePage, supports, type HistoryView, type Page } from "./primary.ts";

function span({ start, end }: { start: number; end: number }) {
  return start === end ? "#" + start : "#" + start + "–" + end;
}

export function HistoryReader({ history, client }: {
  history: HistoryView;
  client: ExtensionServiceBinding;
}) {
  const [open, setOpen] = useState(false);
  const [tag, setTag] = useState(String(history.ranges[0]?.start ?? history.firstTag ?? ""));
  const [page, setPage] = useState<Page | null>(null);
  const [previous, setPrevious] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const text = useRef<HTMLPreElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { version, ranges, firstTag, lastTag, truncated } = history;

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (page) text.current?.focus(); }, [page]);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  function close() {
    controller.current?.abort();
    setReading(false);
    setPage(null);
    setError("");
    setOpen(false);
    toggle.current?.focus();
  }

  async function read(number: number, offset = 0, back: number[] = []) {
    if (!Number.isSafeInteger(number) || firstTag === null || lastTag === null ||
        number < firstTag || number > lastTag) {
      setError("请输入范围内的原文编号。");
      return;
    }
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    const signal = AbortSignal.any([client.signal, next.signal]);
    setReading(true);
    setPage(null);
    setError("");
    try {
      const result = await sourcePage(client, { version, tag: number, offset }, signal);
      if (signal.aborted) return;
      setPrevious(back);
      setPage(result);
    } catch {
      if (!signal.aborted) setError("未能读到这段原文。请核对编号，或重新核对工作以检查版本与权限。");
    } finally {
      if (!signal.aborted) setReading(false);
    }
  }

  const cut = ranges.length > 0 || history.marker !== null || truncated;
  return (
    <section className="dynamite-sources">
      <div className="dynamite-status-heading">
        <h3>{cut ? "本分支已裁切" : "本分支未记录裁切"}</h3>
        {firstTag !== null && lastTag !== null && supports("history-source") && (
          <button ref={toggle} aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
            {open ? "收起原文" : "查阅原文"}
          </button>
        )}
      </div>
      {cut && <p>累计范围：{ranges.slice(0, 3).map(span).join("、") || "未列出"}
        {(ranges.length > 3 || truncated) && "…"}。仅缩短发给模型的历史，原文保留。</p>}
      {cut && history.inputBefore !== undefined && history.inputAfter !== undefined &&
        <p>最近一次裁切 · 本地输入计量 {history.inputBefore.toLocaleString()} → {history.inputAfter.toLocaleString()} Token</p>}
      {firstTag === null && <p>此版本没有可定位的原文。</p>}
      {open && (
        <div className="dynamite-reader">
          <p>原文版本 {version} · 编号 #{firstTag}–{lastTag}，中间可能有空号。</p>
          {cut && <details>
            <summary>核对裁切范围与标记</summary>
            <p>{ranges.map(span).join("、")}{truncated && "（仅列出部分范围）"}</p>
            {history.marker && <p>{history.marker}</p>}
            {history.requestId && <p>最近裁切对应请求 {history.requestId}</p>}
          </details>}
          <form className="dynamite-inline" onSubmit={event => {
            event.preventDefault();
            if (!reading) void read(Number(tag));
          }}>
            <label>原文编号
              <input ref={input} type="text" inputMode="numeric" pattern="[0-9]+" required
                value={tag} onChange={e => { setTag(e.target.value); setError(""); }} disabled={reading} />
            </label>
            <button disabled={reading} type="submit">展开原文</button>
          </form>
          {reading && <p role="status">正在读取原文…</p>}
          {error && <p role="alert">{error}</p>}
          {page && <>
            <p>原文 #{page.tag} · 第 {previous.length + 1} 段{page.nextOffset === null ? " · 已到末尾" : " · 后面还有内容"}</p>
            <pre ref={text} aria-label={"原文 #" + page.tag} tabIndex={0}>{page.text || "（本段为空）"}</pre>
            <div className="dynamite-inline">
              {previous.length > 0 && <button onClick={() => void read(page.tag, previous.at(-1), previous.slice(0, -1))}>上一段</button>}
              {page.nextOffset !== null && <button onClick={() => void read(page.tag, page.nextOffset!, [...previous, page.offset])}>下一段</button>}
              <button onClick={close}>返回工作状态</button>
            </div>
          </>}
        </div>
      )}
    </section>
  );
}
