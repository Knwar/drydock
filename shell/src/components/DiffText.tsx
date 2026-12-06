// A unified diff, as people read it: added lines green, removed red, each
// hunk's place muted; git's own header lines left out. Used by the review sheet
// and by Code (a file's changes, your folder's, a commit's).
export function DiffText({ diff }: { diff: string }) {
  return (
    <pre className="rv-diff mono">
      {diff
        .split('\n')
        .filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (from|to) )/.test(l))
        .map((l, i) => (
          <div key={i} className={l.startsWith('+') ? 'rv-add' : l.startsWith('-') ? 'rv-del' : l.startsWith('@@') ? 'rv-hunk' : undefined}>{l || ' '}</div>
        ))}
    </pre>
  );
}
