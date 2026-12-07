// Proxies the read-only dashboard through Workers VPC. Only GET and HEAD are forwarded.
export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const url = new URL(request.url);
    try {
      return await env.DASH.fetch(`http://dashboard:3000${url.pathname}${url.search}`, {
        method: request.method,
        headers: { accept: request.headers.get("accept") || "*/*" },
      });
    } catch (err) {
      return new Response(`Runner dashboard unreachable: ${err}`, { status: 502 });
    }
  },
};
