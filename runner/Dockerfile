# Self-hosted GitHub Actions runner for HUH.
# Ephemeral: one job per container, then it exits and docker compose
# recreates it with a fresh registration token.
FROM eclipse-temurin:21-jdk-noble

ARG RUNNER_VERSION=2.338.2
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
      git curl unzip ca-certificates jq bash sudo libicu74 libkrb5-3 zlib1g \
    && rm -rf /var/lib/apt/lists/*

# Node 22 (backend + firestore job steps)
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# Android SDK (android job: gradle builds against compileSdk 36)
ENV ANDROID_HOME=/opt/android-sdk
ENV PATH="${ANDROID_HOME}/cmdline-tools/latest/bin:${ANDROID_HOME}/platform-tools:${PATH}"
RUN mkdir -p ${ANDROID_HOME}/cmdline-tools \
    && curl -fsSL -o /tmp/cmdtools.zip https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip \
    && unzip -q /tmp/cmdtools.zip -d ${ANDROID_HOME}/cmdline-tools \
    && mv ${ANDROID_HOME}/cmdline-tools/cmdline-tools ${ANDROID_HOME}/cmdline-tools/latest \
    && rm /tmp/cmdtools.zip \
    && yes | sdkmanager --licenses >/dev/null \
    && sdkmanager "platform-tools" "platforms;android-36" "platforms;android-36.1" "build-tools;36.0.0" >/dev/null

# Actions runner binaries. work and .gradle must PRE-EXIST with runner
# ownership: docker initializes a fresh named volume from the image path's
# content and ownership, and a path that does not exist in the image becomes
# a root-owned volume the runner user cannot write to (jobs die in seconds).
RUN useradd -m runner \
    && mkdir -p /actions-runner /opt/hostedtoolcache /home/runner/.gradle /home/runner/work \
    && curl -fsSL -o /tmp/runner.tar.gz https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz \
    && tar -xzf /tmp/runner.tar.gz -C /actions-runner \
    && rm /tmp/runner.tar.gz \
    && /actions-runner/bin/installdependencies.sh \
    && chown -R runner:runner /actions-runner /opt/hostedtoolcache /opt/android-sdk /home/runner

COPY start-runner.sh /start-runner.sh
RUN chmod +x /start-runner.sh

USER runner
WORKDIR /actions-runner
ENTRYPOINT ["/start-runner.sh"]
