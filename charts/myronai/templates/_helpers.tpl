{{/*
=============================================================================
Naming helpers
=============================================================================
*/}}

{{- define "myronai.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "myronai.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "myronai.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Per-component fullname, e.g. "myronai-api". Call with a dict:
  {{ include "myronai.componentFullname" (dict "root" . "component" "api") }}
*/}}
{{- define "myronai.componentFullname" -}}
{{- printf "%s-%s" (include "myronai.fullname" .root) .component | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
=============================================================================
Labels
=============================================================================
*/}}

{{- define "myronai.labels" -}}
helm.sh/chart: {{ include "myronai.chart" . }}
{{ include "myronai.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "myronai.selectorLabels" -}}
app.kubernetes.io/name: {{ include "myronai.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Component-scoped labels. Call with dict "root" . "component" "api".
Emits the common labels plus app.kubernetes.io/component.
*/}}
{{- define "myronai.componentLabels" -}}
{{ include "myronai.labels" .root }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "myronai.componentSelectorLabels" -}}
{{ include "myronai.selectorLabels" .root }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{/*
=============================================================================
ServiceAccount name
=============================================================================
*/}}
{{- define "myronai.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "myronai.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/*
=============================================================================
Image reference. Call with dict "root" . "image" <component.image>.
Component image (repository/tag/pullPolicy) overrides the top-level image.
Returns "repository:tag".
=============================================================================
*/}}
{{- define "myronai.image" -}}
{{- $top := .root.Values.image -}}
{{- $c := .image | default dict -}}
{{- $repo := $c.repository | default $top.repository -}}
{{- $tag := $c.tag | default $top.tag | default .root.Chart.AppVersion -}}
{{- printf "%s:%s" $repo $tag -}}
{{- end -}}

{{- define "myronai.imagePullPolicy" -}}
{{- $c := .image | default dict -}}
{{- $c.pullPolicy | default .root.Values.image.pullPolicy -}}
{{- end -}}

{{/*
=============================================================================
Secret name — existing secret if provided, else the chart-rendered one.
=============================================================================
*/}}
{{- define "myronai.secretName" -}}
{{- if .Values.secrets.existingSecret -}}
{{- .Values.secrets.existingSecret -}}
{{- else -}}
{{- printf "%s-secrets" (include "myronai.fullname" .) -}}
{{- end -}}
{{- end -}}

{{- define "myronai.configMapName" -}}
{{- printf "%s-config" (include "myronai.fullname" .) -}}
{{- end -}}

{{/*
=============================================================================
COMMON ENV — every app Deployment (api/worker/smtp/mcp) and the migration Job
includes this so the container env is assembled identically everywhere.
  - envFrom the ConfigMap (non-secret) and the Secret (credentials)
  - plus a few values that are computed at render time (in-cluster subchart
    wiring for REDIS_URL / DATABASE_URL when a bundled datastore is enabled).
Call with the root context:  {{ include "myronai.commonEnvFrom" . | nindent 12 }}
=============================================================================
*/}}
{{- define "myronai.commonEnvFrom" -}}
- configMapRef:
    name: {{ include "myronai.configMapName" . }}
- secretRef:
    name: {{ include "myronai.secretName" . }}
{{- end -}}

{{/*
Computed env that overrides/augments envFrom. Emitted as a `env:` list.
Handles bundled-subchart wiring so app pods reach the in-cluster datastore
regardless of the external* connection strings. Call with root context:
  {{ include "myronai.commonEnv" . | nindent 12 }}
*/}}
{{- define "myronai.commonEnv" -}}
{{- if .Values.postgresql.enabled }}
- name: DATABASE_URL
  value: "postgres://{{ .Values.postgresql.auth.username }}:{{ .Values.postgresql.auth.password }}@{{ .Release.Name }}-postgresql:5432/{{ .Values.postgresql.auth.database }}"
{{- end }}
{{- if .Values.valkey.enabled }}
- name: REDIS_URL
  value: "redis://{{ .Release.Name }}-valkey:6379"
{{- end }}
{{- if .Values.minio.enabled }}
- name: S3_ENDPOINT
  value: "http://{{ .Release.Name }}-minio:9000"
{{- end }}
{{- end -}}
