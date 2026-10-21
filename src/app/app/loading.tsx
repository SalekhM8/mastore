/**
 * Shown the moment a seller moves to another page, while the server builds it: the page's shape,
 * so a click always answers at once. Matches PageHeader and the card list most pages use.
 */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading">
      <div className="mb-8">
        <div className="skeleton h-4 w-24" />
        <div className="skeleton mt-3 h-8 w-64 max-w-full" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="card p-5">
            <div className="skeleton h-4 w-28" />
            <div className="skeleton mt-3 h-7 w-16" />
          </div>
        ))}
      </div>
      <div className="card mt-8 divide-y divide-line">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="flex items-center gap-4 px-5 py-4">
            <div className="skeleton h-10 w-10 flex-none" />
            <div className="min-w-0 flex-1">
              <div className="skeleton h-4 w-2/3" />
              <div className="skeleton mt-2 h-3 w-1/3" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
