# Nota: los comandos con IDs reales van en tu archivo local ignorado (no en Git).

# PASO 1: Variables y APIs
$PROJECT_ID   = "<PROJECT_ID>"
$REGION       = "us-central1"
$SERVICE_NAME = "<SERVICE_NAME>"
$API_ID       = "<API_ID>"
$CONFIG_ID    = "cliente-config-v1"
$GATEWAY_ID   = "<GATEWAY_ID>"
$SA_RUN       = "<SA_RUN>@$PROJECT_ID.iam.gserviceaccount.com"
$SA_GATEWAY   = "<SA_GATEWAY>@$PROJECT_ID.iam.gserviceaccount.com"

gcloud config set project $PROJECT_ID
gcloud services enable run.googleapis.com apigateway.googleapis.com servicemanagement.googleapis.com servicecontrol.googleapis.com

# PASO 2: Cloud Run (inicial y actualización)
gcloud run deploy $SERVICE_NAME --source . --region $REGION --project $PROJECT_ID --no-allow-unauthenticated --service-account $SA_RUN --set-env-vars="^|^FIREBASE_PROJECT_ID=$PROJECT_ID|ALLOWED_ORIGINS=https://$PROJECT_ID.web.app,https://$PROJECT_ID.firebaseapp.com" --port 8080 --memory 1Gi --cpu 1
gcloud run services update $SERVICE_NAME --project=$PROJECT_ID --region=$REGION --set-env-vars="^|^FIREBASE_PROJECT_ID=$PROJECT_ID|ALLOWED_ORIGINS=https://$PROJECT_ID.web.app,https://$PROJECT_ID.firebaseapp.com,<ALLOWED_ORIGIN_EXTRA>|BQ_ENABLED=true|BQ_PROJECT_ID=$PROJECT_ID|BQ_DATASET_ID=<BQ_DATASET>|BQ_LOCATION=EU|BQ_TABLE_PRODUCTOS=<BQ_TABLE_PRODUCTOS>|BQ_TABLE_RESUMEN_SEG=<BQ_TABLE_RESUMEN_SEG>|BQ_TABLE_SEGMENTACION=<BQ_TABLE_SEGMENTACION>|VERTEX_PROJECT_ID=$PROJECT_ID|VERTEX_LOCATION=$REGION|VERTEX_MODEL_NAME=gemini-2.5-flash"

# PASO 3 y seguridad Cloud Run
gcloud run services add-iam-policy-binding $SERVICE_NAME --region $REGION --member="serviceAccount:$SA_GATEWAY" --role="roles/run.invoker" --project=$PROJECT_ID
gcloud beta run services update $SERVICE_NAME --region=$REGION --no-iap --project=$PROJECT_ID

# PASO 4: API Gateway
gcloud api-gateway apis create $API_ID --project=$PROJECT_ID
gcloud api-gateway apis describe $API_ID --project=$PROJECT_ID --format="value(managedService)"
gcloud api-gateway api-configs create $CONFIG_ID --api=$API_ID --openapi-spec="openapi2-run.yaml" --backend-auth-service-account=$SA_GATEWAY --project=$PROJECT_ID
gcloud api-gateway gateways create $GATEWAY_ID --api=$API_ID --api-config=$CONFIG_ID --location=$REGION --project=$PROJECT_ID
gcloud api-gateway gateways describe $GATEWAY_ID --location=$REGION --project=$PROJECT_ID --format="value(defaultHostname)"

# Actualizar Gateway con ID único
$CONFIG_ID = "cliente-config-$(Get-Date -Format 'yyyyMMdd-HHmm')"
gcloud api-gateway api-configs create $CONFIG_ID --api=$API_ID --openapi-spec="openapi2-run.yaml" --backend-auth-service-account=$SA_GATEWAY --project=$PROJECT_ID
gcloud api-gateway gateways update $GATEWAY_ID --api=$API_ID --api-config=$CONFIG_ID --location=$REGION --project=$PROJECT_ID

# PASO 5: Firebase Hosting
.\firebase-tools-win.exe login
.\firebase-tools-win.exe use $PROJECT_ID
.\firebase-tools-win.exe deploy --only hosting