FROM cloudron/node-base:24-20261202@sha256:68a3c20110324a7512fb3f297412f872efc5844700fa7d8b53693ed968741528

RUN mkdir -p /app/code
WORKDIR /app/code

RUN apt-get update && \
    apt-get install -y --no-install-recommends shared-mime-info && \
    rm -r /var/cache/apt /var/lib/apt/lists

# SURFER_COMMIT is a reference for renovate when building from master. The pipeline always builds from the branch it is run on
# renovate: datasource=git-refs packageName=https://git.cloudron.io/apps/surfer branch=master
ARG SURFER_COMMIT=bfb9f889aeb20031feb2eba59412d3328692f15b

COPY . /app/code/

RUN npm install
RUN npm run build
RUN npm cache clean --force

COPY start.sh /app/code/

CMD [ "/app/code/start.sh" ]
