# Stage 1: Compile the C backend engine
FROM gcc:13-bookworm AS c-builder
WORKDIR /build
COPY test.c .
RUN gcc -O2 test.c -o aqi_system

# Stage 2: Compile Java HTTP bridge & run with JRE
FROM eclipse-temurin:21-jdk-jammy
WORKDIR /app

COPY --from=c-builder /build/aqi_system ./aqi_system
COPY Server.java .
RUN javac Server.java

COPY public/ ./public/
COPY *.DAT ./
RUN mkdir -p /app/data

ENV PORT=8080
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["java", "Server", "--health"]

CMD ["java", "Server"]
