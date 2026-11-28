import type { CuratedFamily } from './types';

export const cloudPlatforms: CuratedFamily = {
  family: 'Cloud platforms',
  category: 'tool',
  subtype: 'cloud platform',
  entries: [
    { name: 'AWS', aliases: ['Amazon Web Services'], onet: ['Amazon Web Services AWS software'] },
    { name: 'Google Cloud', aliases: ['GCP', 'Google Cloud Platform'], onet: ['Google Cloud software'] },
    { name: 'Azure', aliases: ['Microsoft Azure'], onet: ['Microsoft Azure software'] },
    { name: 'Oracle Cloud', aliases: ['OCI', 'Oracle Cloud Infrastructure'], onet: ['Oracle Cloud software'] },
    { name: 'IBM Cloud', onet: ['IBM Cloud'] },
  ],
  groups: [{ name: 'Cloud platforms', members: ['AWS', 'Google Cloud', 'Azure', 'Oracle Cloud', 'IBM Cloud'] }],
};

/**
 * Individual services. Each satisfies its platform, and services that do
 * the same job on different clouds are grouped, so EC2 experience earns
 * half credit toward "Compute Engine" as well as full credit toward "AWS".
 * Warehouses, streaming, NoSQL and IaC services live with their families
 * (data, databases, DevOps) so each group stays in one place.
 */
export const cloudServices: CuratedFamily = {
  family: 'Cloud services',
  category: 'tool',
  subtype: 'cloud service',
  entries: [
    // Compute
    { name: 'EC2', aliases: ['Amazon EC2', 'AWS EC2'], onet: ['Amazon Elastic Compute Cloud EC2'], satisfies: ['AWS'] },
    { name: 'Compute Engine', aliases: ['GCE', 'Google Compute Engine'], onet: ['Google Compute Engine (GCE)'], satisfies: ['Google Cloud'] },
    { name: 'Azure Virtual Machines', aliases: ['Azure VMs'], satisfies: ['Azure'] },
    // Object storage
    { name: 'S3', aliases: ['Amazon S3', 'AWS S3'], onet: ['Amazon Simple Storage Service S3'], satisfies: ['AWS'] },
    { name: 'Google Cloud Storage', aliases: ['GCS'], satisfies: ['Google Cloud'] },
    { name: 'Azure Blob Storage', satisfies: ['Azure'] },
    // Serverless functions
    { name: 'AWS Lambda', aliases: ['Amazon Lambda'], satisfies: ['AWS'] },
    { name: 'Google Cloud Functions', aliases: ['Cloud Functions'], satisfies: ['Google Cloud'] },
    { name: 'Azure Functions', satisfies: ['Azure'] },
    // Containers
    { name: 'ECS', aliases: ['Amazon ECS', 'AWS ECS'], onet: ['Amazon Elastic Container Service ECS'], satisfies: ['AWS'] },
    { name: 'AWS Fargate', aliases: ['Fargate'], satisfies: ['AWS'] },
    { name: 'Cloud Run', aliases: ['Google Cloud Run'], satisfies: ['Google Cloud'] },
    { name: 'EKS', aliases: ['Amazon EKS', 'AWS EKS'], satisfies: ['AWS', 'Kubernetes'] },
    { name: 'GKE', aliases: ['Google Kubernetes Engine'], satisfies: ['Google Cloud', 'Kubernetes'] },
    { name: 'AKS', aliases: ['Azure Kubernetes Service'], satisfies: ['Azure', 'Kubernetes'] },
    // Managed ML
    { name: 'SageMaker', aliases: ['Amazon SageMaker', 'AWS SageMaker'], onet: ['Amazon Web Services AWS SageMaker'], satisfies: ['AWS'] },
    { name: 'Vertex AI', aliases: ['Google Vertex AI'], satisfies: ['Google Cloud'] },
    { name: 'Azure Machine Learning', aliases: ['Azure ML'], satisfies: ['Azure'] },
    { name: 'Amazon Bedrock', aliases: ['AWS Bedrock'], satisfies: ['AWS'] },
    { name: 'Azure OpenAI', aliases: ['Azure OpenAI Service'], satisfies: ['Azure', 'OpenAI API'] },
    // Managed Spark/Hadoop
    { name: 'EMR', aliases: ['Amazon EMR', 'AWS EMR', 'Elastic MapReduce'], onet: ['AWS Elastic MapReduce (EMR)'], satisfies: ['AWS'] },
    { name: 'Dataproc', aliases: ['Google Dataproc', 'Cloud Dataproc'], satisfies: ['Google Cloud'] },
    { name: 'Azure HDInsight', aliases: ['HDInsight'], satisfies: ['Azure'] },
    // Managed relational
    { name: 'Amazon RDS', aliases: ['AWS RDS'], satisfies: ['AWS'] },
    { name: 'Amazon Aurora', aliases: ['AWS Aurora'], satisfies: ['AWS'] },
    { name: 'Cloud SQL', aliases: ['Google Cloud SQL'], satisfies: ['Google Cloud'] },
    { name: 'Azure SQL Database', aliases: ['Azure SQL'], satisfies: ['Azure'] },
    // Monitoring
    { name: 'CloudWatch', aliases: ['Amazon CloudWatch', 'AWS CloudWatch'], subtype: 'observability', satisfies: ['AWS'] },
    { name: 'Azure Monitor', subtype: 'observability', satisfies: ['Azure'] },
  ],
  groups: [
    { name: 'Cloud virtual machines', members: ['EC2', 'Compute Engine', 'Azure Virtual Machines'] },
    { name: 'Cloud object storage', members: ['S3', 'Google Cloud Storage', 'Azure Blob Storage'] },
    { name: 'Serverless functions', members: ['AWS Lambda', 'Google Cloud Functions', 'Azure Functions'] },
    { name: 'Managed Kubernetes', members: ['EKS', 'GKE', 'AKS'] },
    {
      name: 'Serverless containers',
      members: ['ECS', 'AWS Fargate', 'Cloud Run'],
      contested: 'ECS is closer to an orchestrator than Cloud Run is; kept together as "run containers without managing Kubernetes".',
    },
    { name: 'Managed ML platforms', members: ['SageMaker', 'Vertex AI', 'Azure Machine Learning'] },
    { name: 'Managed Spark and Hadoop', members: ['EMR', 'Dataproc', 'Azure HDInsight'] },
    { name: 'Managed relational databases', members: ['Amazon RDS', 'Amazon Aurora', 'Cloud SQL', 'Azure SQL Database'] },
  ],
};
