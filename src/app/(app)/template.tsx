/** A template (unlike a layout) mounts again on every navigation, so each page fades in. It adds no data fetching, so status codes are untouched. */
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="page-enter">{children}</div>;
}
