FROM denoland/deno:2.9.8

# The port that your application listens to.
ARG PORT=4505
EXPOSE ${PORT}

WORKDIR /app

# Prefer not to run as root.
USER deno

# Cache dependencies as a layer (re-run only when config, lockfile or server sources change).
COPY deno.json deno.lock types.ts ./
COPY api/ api/
RUN deno cache api/index.ts

# These steps will be re-run upon each file change in your working directory:
COPY . .

CMD ["deno", "task", "start"]
