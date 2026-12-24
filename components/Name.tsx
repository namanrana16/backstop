/** A name from outside: it may run from right to left, or for 300 letters. */
export function Name({ children }: { children: string }) {
  return (
    <span className="threeLines">
      <bdi>{children}</bdi>
    </span>
  );
}
