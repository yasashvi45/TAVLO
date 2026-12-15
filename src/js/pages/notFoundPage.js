export function renderNotFoundPage(container) {
  container.innerHTML = `
    <section class="section">
      <div class="container auth-container">
        <div class="surface-card panel-pad form-stack">
          <p class="section-kicker">404</p>
          <h1>Page not found</h1>
          <p class="section-subtitle">
            The page you requested does not exist on TAVLO. Return to the marketplace homepage or explore available food.
          </p>
          <div class="hero-actions">
            <a href="/" data-link class="btn btn-primary">Back to Home</a>
            <a href="/explore" data-link class="btn btn-secondary">Explore Food</a>
          </div>
        </div>
      </div>
    </section>
  `;
}
