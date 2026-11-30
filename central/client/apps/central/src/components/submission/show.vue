<!--
Copyright 2021 ODK Central Developers
See the NOTICE file at the top-level directory of this distribution and at
https://github.com/getodk/central-frontend/blob/master/NOTICE.

This file is part of ODK Central. It is subject to the license terms in
the LICENSE file found in the top-level directory of this distribution and at
https://www.apache.org/licenses/LICENSE-2.0. No part of ODK Central,
including this file, may be copied, modified, propagated, or distributed
except according to the terms contained in the LICENSE file.
-->
<template>
  <div id="submission-show">
    <breadcrumbs v-if="dataExists" :links="breadcrumbLinks"/>
    <page-head v-show="dataExists">
      <template #title>{{ submission.dataExists ? submission.instanceNameOrId : '' }} <submission-review-state v-if="submission.dataExists" class="record-status" :value="submission.__system.reviewState"/></template>
    </page-head>
    <page-body>
      <loading :state="initiallyLoading"/>
      <div v-show="dataExists" class="record-layout">
        <div class="record-details-column">
          <submission-basic-details/>
        </div>
        <div class="record-activity-column">
          <submission-activity :project-id="projectId" :xml-form-id="xmlFormId"
            :instance-id="instanceId" @review="reviewModal.show()"
            @comment="fetchActivityData" @delete="deleteModal.show()"/>
        </div>
      </div>
      <submission-claim-evidence v-if="dataExists" :project-id="projectId"
        :xml-form-id="xmlFormId" :instance-id="instanceId"/>
      <submission-capture-challenges v-if="dataExists" :project-id="projectId"
        :xml-form-id="xmlFormId" :instance-id="instanceId"/>
      <submission-media-extractions v-if="dataExists" :project-id="projectId"
        :xml-form-id="xmlFormId" :instance-id="instanceId"/>
      <submission-geo-assessments v-if="dataExists" :project-id="projectId"
        :xml-form-id="xmlFormId" :instance-id="instanceId"/>
    </page-body>
    <submission-update-review-state v-bind="reviewModal" :project-id="projectId"
      :xml-form-id="xmlFormId" :submission="submission"
      @hide="reviewModal.hide()" @success="afterReview"/>
    <submission-delete v-bind="deleteModal" :submission="submission"
      :awaiting-response="awaitingResponse" @hide="deleteModal.hide()"
      @delete="requestDelete"/>
  </div>
</template>

<script>
import { useI18n } from 'vue-i18n';

import Breadcrumbs from '../breadcrumbs.vue';
import Loading from '../loading.vue';
import PageBody from '../page/body.vue';
import PageHead from '../page/head.vue';
import SubmissionActivity from './activity.vue';
import SubmissionReviewState from './review-state.vue';
import SubmissionBasicDetails from './basic-details.vue';
import SubmissionClaimEvidence from './claim-evidence.vue';
import SubmissionCaptureChallenges from './capture-challenges.vue';
import SubmissionMediaExtractions from './media-extractions.vue';
import SubmissionGeoAssessments from './geo-assessments.vue';
import SubmissionUpdateReviewState from './update-review-state.vue';
import SubmissionDelete from './delete.vue';

import useFields from '../../request-data/fields';
import useRoutes from '../../composables/routes';
import useRequest from '../../composables/request';
import useSubmission from '../../request-data/submission';
import { apiPaths } from '../../util/request';
import { modalData, setDocumentTitle } from '../../util/reactivity';
import { useRequestData } from '../../request-data';
import { noop } from '../../util/util';

export default {
  name: 'SubmissionShow',
  components: {
    Breadcrumbs,
    Loading,
    PageBody,
    PageHead,
    SubmissionActivity,
    SubmissionReviewState,
    SubmissionBasicDetails,
    SubmissionClaimEvidence,
    SubmissionCaptureChallenges,
    SubmissionMediaExtractions,
    SubmissionGeoAssessments,
    SubmissionDelete,
    SubmissionUpdateReviewState
  },
  inject: ['alert'],
  props: {
    projectId: {
      type: String,
      required: true
    },
    xmlFormId: {
      type: String,
      required: true
    },
    instanceId: {
      type: String,
      required: true
    }
  },
  setup() {
    const { project, form, resourceStates } = useRequestData();
    const { request, awaitingResponse } = useRequest();

    const { submission, submissionVersion, audits, comments, diffs } = useSubmission();
    const fields = useFields();

    const { t } = useI18n();
    setDocumentTitle(() => (submission.dataExists
      ? [`${t('title.details')}: ${submission.instanceNameOrId}`]
      : [t('title.details')]));

    const { formPath, projectPath } = useRoutes();
    return {
      project, form, submission, submissionVersion, audits, comments, diffs, fields,
      request, awaitingResponse, ...resourceStates([project, form, submission]),
      reviewModal: modalData(), deleteModal: modalData(),
      formPath, projectPath
    };
  },
  computed: {
    breadcrumbLinks() {
      return [
        { text: this.project.dataExists ? this.project.nameWithArchived : this.$t('resource.project'), path: this.projectPath(), icon: 'icon-archive' },
        { text: this.form.dataExists ? this.form.nameOrId : this.$t('resource.form'), path: this.formPath(), icon: 'icon-file' },
        { text: this.submission.instanceNameOrId }
      ];
    }
  },
  created() {
    this.fetchData();
  },
  methods: {
    fetchActivityData() {
      Promise.allSettled([
        this.audits.request({
          url: apiPaths.submissionAudits(
            this.projectId,
            this.xmlFormId,
            this.instanceId
          ),
          extended: true
        }),
        this.comments.request({
          url: apiPaths.submissionComments(
            this.projectId,
            this.xmlFormId,
            this.instanceId
          ),
          extended: true
        }),
        this.diffs.request({
          url: apiPaths.submissionDiffs(
            this.projectId,
            this.xmlFormId,
            this.instanceId
          )
        })
      ]);
    },
    fetchData() {
      Promise.allSettled([
        // We do not reconcile this.project.lastSubmission and
        // this.submission.__system.submissionDate.
        this.project.request({
          url: apiPaths.project(this.projectId),
          extended: true,
          resend: false
        }),
        this.form.request({
          url: apiPaths.form(this.projectId, this.xmlFormId),
          extended: false
        }),
        this.submission.request({
          url: apiPaths.odataSubmission(
            this.projectId,
            this.xmlFormId,
            this.instanceId,
            { $select: '__id,__system,meta' }
          )
        }),
        this.submissionVersion.request({
          url: apiPaths.submissionVersion(
            this.projectId,
            this.xmlFormId,
            this.instanceId,
            this.instanceId
          )
        }),
        this.fields.request({
          url: apiPaths.fields(this.projectId, this.xmlFormId)
        })
      ]);
      this.fetchActivityData();
    },
    afterReview(reviewState) {
      this.fetchActivityData();
      this.reviewModal.hide();
      this.alert.success(this.$t('alert.updateReviewState'));
      this.submission.__system.reviewState = reviewState;
    },
    requestDelete([{ __id: instanceId }]) {
      this.request({
        method: 'DELETE',
        url: apiPaths.submission(this.projectId, this.xmlFormId, instanceId),
        fulfillProblem: ({ code }) => code === 404.1
      })
        .then(() => {
          const message = this.$t('alert.submissionDeleted');
          this.$router.push(this.formPath('submissions'))
            .then(() => { this.alert.success(message); });
        })
        .catch(noop);
    }
  }
};
</script>

<style lang="scss">
  #submission-show .page-section-heading {
    font-size: 24px;
  }
</style>

<i18n lang="json5">
{
  "en": {
    // This is shown at the top of the page.
    "back": {
      "title": "Submission Detail",
      "back": "Back to Submissions Table"
    }
  }
}
</i18n>

<!-- Autogenerated by destructure.js -->
<i18n>
{
  "cs": {
    "back": {
      "title": "Detail odeslání",
      "back": "Zpět k tabulce odeslání"
    }
  },
  "de": {
    "back": {
      "title": "Übermittlungsdetail",
      "back": "Zurück zur Übermittlungstabelle"
    }
  },
  "es": {
    "back": {
      "title": "Detalle de envío",
      "back": "Volver a la tabla de envíos"
    }
  },
  "fr": {
    "back": {
      "title": "Détails de la soumission",
      "back": "Retour au tableau de soumissions"
    }
  },
  "id": {
    "back": {
      "title": "Detail kiriman",
      "back": "Kembali ke tabel kiriman"
    }
  },
  "it": {
    "back": {
      "title": "Dettagli invio",
      "back": "Indietro alla tabella degli invii"
    }
  },
  "ja": {
    "back": {
      "title": "提出フォームの詳細",
      "back": "提出フォームの一覧に戻る"
    }
  },
  "pt": {
    "back": {
      "title": "Detalhes da resposta",
      "back": "Voltar à tabela de respostas"
    }
  },
  "sw": {
    "back": {
      "title": "Maelezo ya Uwasilishaji",
      "back": "Rudi kwenye Jedwali la Mawasilisho"
    }
  },
  "zh": {
    "back": {
      "title": "提交详情",
      "back": "返回提交表格"
    }
  },
  "zh-Hant": {
    "back": {
      "title": "提交詳情",
      "back": "返回提交表"
    }
  }
}
</i18n>

<style lang="scss">
#submission-show {
  .record-layout { display: grid; grid-template-columns: minmax(260px, 1fr) minmax(0, 2fr); gap: 24px; align-items: start; margin-bottom: 24px; }
  .record-layout > div { min-width: 0; }
  .record-layout .page-section { margin-bottom: 0; background: #fff; border: 1px solid var(--border-default); border-radius: 10px; padding: 20px; }
  .record-layout .page-section-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 18px; }
  .record-layout .page-section-heading > span:first-child { font-size: 18px; font-weight: 700; margin-right: auto; }
  #submission-basic-details .icon-file { display: none; }
  #submission-basic-details dl > div { display: grid; grid-template-columns: 105px minmax(0, 1fr); gap: 12px; padding: 9px 0; }
  #submission-basic-details dt { font-size: 12px; color: var(--text-secondary); }
  #submission-basic-details dd { font-size: 14px; margin: 0; }
  .record-status { display: inline-flex; gap: 6px; vertical-align: middle; margin-left: 10px; font-size: 13px; font-weight: 500; padding: 6px 10px; background: #eaf0f2; border-radius: 6px; }
  #submission-activity-review-button { background: #0c7890; border-color: #0c7890; color: #fff; }
  #submission-activity-delete-button { color: #a42727; }
  #submission-comment textarea { background: #fff; border: 1px solid #d7e2e7; border-radius: 7px; padding: 12px; }
  .submission-feed-entry { box-shadow: none; border: 1px solid #edf1f3; border-radius: 8px; }
  @media (max-width: 900px) { .record-layout { grid-template-columns: minmax(0, 1fr); gap: 16px; } }
}
</style>
