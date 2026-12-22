<?php
/**
 * Plugin Name: NOA newsroom
 * Description: Editorial disclosures, named approval and real-media confirmation (NOA-206, NOA-209).
 */
namespace NOA\Newsroom;

defined('ABSPATH') || exit;

const FIELDS = array(
    '_noa_sponsored'    => 'boolean',
    '_noa_sponsor_name' => 'string',
    '_noa_ai_helped'    => 'boolean',
);
const REVIEW = '_noa_editor_approval';
const SIGN_OFF_ROLE = 'noa_sign_off_editor';
const CORRECTION = '_noa_correction';
const ARCHIVE = '_noa_archived_story';
const REVIEW_REQUIRED = 'Save the draft, then have a sign-off editor approve this version before publishing or scheduling.';

// Check explicit site membership. Multisite super admins pass capability
// checks automatically, but they still need the role on this edition.
function sign_off_editor($user) {
    return $user && in_array(SIGN_OFF_ROLE, $user->roles, true) && trim($user->display_name) !== '';
}

function can_approve($id) {
    return sign_off_editor(wp_get_current_user()) && current_user_can('edit_post', $id)
        && current_user_can('publish_posts');
}

// Published stories predating the newsroom plugin have no approval record.
// Preserve their status when a sign-off editor later corrects the copy.
function archived($id) {
    $record = get_post_meta($id, REVIEW, true);
    return !empty($record['archive']) || (!$record && (get_post_status($id) === 'publish'
        || get_post_meta($id, ARCHIVE, true)));
}

// An old story may be pulled and returned to draft. Remember that it was
// already published without scanning or writing to the rest of the archive.
// Ignore nested transitions from the direct-publication guard below.
add_action('post_updated', function ($id, $after, $before) {
    if ($after->post_type === 'post' && $before->post_status === 'publish' && $after->post_status !== 'publish'
        && !doing_action('transition_post_status') && !get_post_meta($id, REVIEW, true)) {
        update_post_meta($id, ARCHIVE, true);
    }
}, 10, 3);

function current_version($post) {
    return version($post, disclosures($post->ID), get_post_thumbnail_id($post->ID));
}

function disclosures($id, $changes = array()) {
    $values = array();
    foreach (FIELDS as $key => $type) {
        $raw = array_key_exists($key, $changes) ? $changes[$key] : get_post_meta($id, $key, true);
        $values[$key] = $type === 'boolean' ? rest_sanitize_boolean($raw) : sanitize_text_field($raw);
    }
    return $values;
}

function sponsor_error($fields) {
    return $fields['_noa_sponsored'] && $fields['_noa_sponsor_name'] === ''
        ? 'Enter a sponsor name for sponsored articles.' : '';
}

// Bind approval to the actual saved copy. Scheduling, slugs and modification
// timestamps can change during publication without changing the reviewed text.
function version($post, $fields, $thumbnail) {
    return hash('sha256', wp_json_encode(array(
        (int) $post->ID, (int) $post->post_author, $post->post_title, $post->post_excerpt,
        $post->post_content, (int) $thumbnail, $fields,
    )));
}

function review_state($post) {
    $id = $post->ID;
    $version = current_version($post);
    $record = get_post_meta($id, REVIEW, true);
    return array(
        'version' => $version,
        'canApprove' => can_approve($id),
        'archive' => archived($id),
        'approved' => has_approval($id, $version) ? $record : null,
    );
}

function approve($post, $expected_version) {
    if (!can_approve($post->ID)) {
        return new \WP_Error('noa_forbidden', 'A sign-off editor is required.', array('status' => 403));
    }
    if (!in_array($post->post_status, array('draft', 'pending', 'private'), true)
        || review_state($post)['version'] !== $expected_version) {
        return new \WP_Error('noa_changed', 'Reload and review the latest draft.', array('status' => 409));
    }
    if ($error = sponsor_error(disclosures($post->ID))) {
        return new \WP_Error('noa_sponsor', $error, array('status' => 400));
    }
    return record_approval($post, $expected_version);
}

function record_approval($post, $expected_version) {
    $editor = wp_get_current_user();
    $record = array(
        'editorId' => $editor->ID,
        'role' => SIGN_OFF_ROLE,
        'archive' => archived($post->ID),
        'name' => trim($editor->display_name),
        'at' => gmdate('c'),
        'version' => $expected_version,
    );
    update_post_meta($post->ID, REVIEW, wp_slash($record));
    return get_post_meta($post->ID, REVIEW, true) === $record
        ? $record : new \WP_Error('noa_save', 'Could not record approval.', array('status' => 500));
}

add_action('init', function () {
    // Must-use plugins have no activation hook. Roles are per site.
    if (!get_role(SIGN_OFF_ROLE) && ($editor = get_role('editor'))) {
        add_role(SIGN_OFF_ROLE, 'Sign-off editor', $editor->capabilities);
    }
    foreach (FIELDS as $key => $type) {
        register_post_meta('post', $key, array(
            'type' => $type, 'single' => true, 'show_in_rest' => true,
            'default' => $type === 'boolean' ? false : '',
            'sanitize_callback' => $type === 'boolean' ? 'rest_sanitize_boolean' : 'sanitize_text_field',
            'auth_callback' => function ($allowed, $key, $id) {
                return current_user_can('edit_post', $id);
            },
        ));
    }
});

add_action('rest_api_init', function () {
    // Single-use editor input. Never prefill a new update with the last note.
    register_rest_field('post', 'noaCorrection', array(
        'get_callback' => function () { return ''; },
        'schema' => array('type' => 'string', 'context' => array('edit'), 'maxLength' => 280),
    ));
    // Approval is never writable post meta. Only expose it to the editing UI.
    register_rest_field('post', 'noaReview', array(
        'get_callback' => function ($data, $field, $request) {
            $id = $data['id'] ?? 0;
            return $request['context'] === 'edit' && current_user_can('edit_post', $id)
                ? review_state(get_post($id)) : null;
        },
        'schema' => array('type' => 'object', 'context' => array('edit'), 'readonly' => true),
    ));
    register_rest_route('noa/v1', '/posts/(?P<id>\d+)/approve', array(
        'methods' => 'POST',
        'permission_callback' => function ($request) {
            return can_approve((int) $request['id']);
        },
        'callback' => function ($request) {
            $post = get_post((int) $request['id']);
            if (!$post || $post->post_type !== 'post') {
                return new \WP_Error('noa_post', 'Article not found.', array('status' => 404));
            }
            return approve($post, $request['version']);
        },
        'args' => array('version' => array('type' => 'string', 'required' => true)),
    ));
});

function has_approval($id, $version) {
    $record = get_post_meta($id, REVIEW, true);
    return ($record['role'] ?? '') === SIGN_OFF_ROLE && ($record['version'] ?? '') === $version
        && !empty($record['editorId']) && !empty($record['name']) && !empty($record['at'])
        && sign_off_editor(get_userdata($record['editorId']));
}

function publication_error($id, $changes, $meta, $thumbnail = null, $note = '') {
    $saved = $id ? get_post($id) : null;
    $fields = disclosures($id, $meta);
    if ($id && archived($id) && ($fields['_noa_sponsored'] || $fields['_noa_ai_helped'])) {
        return 'Existing articles keep both disclosure flags off.';
    }
    if ($error = sponsor_error($fields)) {
        return $error;
    }
    if (!$saved) {
        return REVIEW_REQUIRED;
    }
    $candidate = (object) array_merge((array) $saved, $changes);
    $version = version($candidate, $fields, $thumbnail ?? get_post_thumbnail_id($id));
    if ($saved->post_status === 'publish' && $changes['post_status'] === 'publish') {
        if ($version === current_version($saved)) {
            return '';
        }
        if (!can_approve($id)) {
            return 'Only a sign-off editor can correct a published article.';
        }
        if ($note === '' || mb_strlen($note) > 280) {
            return 'Describe what changed in the Newsroom panel in 1 to 280 characters.';
        }
        return '';
    }
    return has_approval($id, $version) ? '' : REVIEW_REQUIRED;
}

// REST writes meta and media after the post row, so check incoming values too.
add_filter('rest_pre_insert_post', function ($post, $request) {
    $id = (int) ($post->ID ?? 0);
    $changes = (array) $post;
    $changes['post_status'] = $post->post_status ?? ($id ? get_post_status($id) : 'draft');
    if ($id && archived($id) && (!empty($request['meta']['_noa_sponsored']) || !empty($request['meta']['_noa_ai_helped']))) {
        return new \WP_Error('noa_archive', 'Existing articles keep both disclosure flags off.', array('status' => 409));
    }
    if (in_array($changes['post_status'], array('publish', 'future'), true)) {
        $post->noa_correction = sanitize_text_field($request['noaCorrection'] ?? '');
        $error = publication_error($id, $changes, (array) $request['meta'], $request['featured_media'], $post->noa_correction);
        if ($error) {
            return new \WP_Error('noa_review_required', $error, array('status' => 409));
        }
    }
    return $post;
}, 10, 2);

// Classic editor, quick edit, imports, WP-CLI and other wp_insert_post callers.
add_filter('wp_insert_post_data', function ($data, $args) {
    if ($data['post_type'] !== 'post' || !in_array($data['post_status'], array('publish', 'future'), true)) {
        return $data;
    }
    $id = (int) ($args['ID'] ?? 0);
    $classic = classic_fields($id);
    $meta = $classic ?? wp_unslash($args['meta_input'] ?? array());
    $input = $classic !== null ? $_POST : $args;
    $note = sanitize_text_field(wp_unslash($input['noa_correction'] ?? ''));
    $thumbnail = $args['_thumbnail_id'] ?? $meta['_thumbnail_id'] ?? null;
    $error = publication_error($id, wp_unslash($data), $meta, $thumbnail, $note);
    if ($error) {
        if ($id && get_post_status($id) === 'publish') {
            wp_die(esc_html($error), '', array('response' => 409, 'back_link' => true));
        }
        $data['post_status'] = 'pending';
        add_filter('redirect_post_location', function ($url) use ($error) {
            return add_query_arg('noa_review', $error === REVIEW_REQUIRED ? 'editor' : 'sponsor', $url);
        });
    } elseif ($note !== '' && $data['post_status'] === 'publish' && get_post_status($id) === 'publish' && can_approve($id)) {
        record_correction_after_save($id, current_version(get_post($id)), $note);
    }
    return $data;
}, PHP_INT_MAX, 2);

add_action('admin_notices', function () {
    if (isset($_GET['noa_review'])) {
        $message = $_GET['noa_review'] === 'editor' ? REVIEW_REQUIRED : 'Enter the sponsor name before publishing.';
        echo '<div class="notice notice-error"><p>' . esc_html($message) . '</p></div>';
    }
});

// Core cron calls wp_publish_post directly, bypassing wp_insert_post_data.
// Move unapproved legacy schedules to pending before the core callback runs.
add_action('publish_future_post', function ($id) {
    $post = get_post($id);
    if ($post && $post->post_type === 'post' && $post->post_status === 'future'
        && publication_error($id, array('post_status' => 'publish'), array())) {
        wp_update_post(array('ID' => $id, 'post_status' => 'pending'));
    }
}, 1);

// A plugin can also call wp_publish_post() outside cron. Core has no
// pre-write filter on that low-level path. Restore pending immediately,
// before the reader webhook or other subscribers can announce the story.
add_action('transition_post_status', function ($new, $old, $post) {
    if ($new !== 'publish' || $old === 'publish' || $post->post_type !== 'post') {
        return;
    }
    $version = current_version($post);
    if (!has_approval($post->ID, $version)) {
        $post->post_status = 'pending';
        wp_update_post(array('ID' => $post->ID, 'post_status' => 'pending'));
    }
}, 0, 3);

// Wait for the REST controller or classic editor to finish saving media and
// metadata. Record the approval and note before the reader webhook runs.
function record_correction_after_save($id, $previous, $note) {
    $callback = function ($saved_id, $post) use (&$callback, $id, $previous, $note) {
        if ($saved_id !== $id) {
            return;
        }
        remove_action('wp_after_insert_post', $callback, 5);
        $version = current_version($post);
        if ($post->post_status !== 'publish' || $version === $previous || !can_approve($id)) {
            return;
        }
        $approval = record_approval($post, $version);
        if (is_wp_error($approval) || !add_post_meta($id, CORRECTION, wp_slash($approval + array('note' => $note)))) {
            wp_die('Could not record the correction. Check the article before continuing.', '', array('response' => 500));
        }
    };
    add_action('wp_after_insert_post', $callback, 5, 2);
}

add_action('graphql_register_types', function () {
    register_graphql_object_type('NoaCorrection', array(
        'fields' => array('date' => array('type' => 'String'), 'note' => array('type' => 'String')),
    ));
    register_graphql_field('Post', 'noaCorrections', array(
        'type' => array('list_of' => 'NoaCorrection'),
        'resolve' => function ($post) {
            return array_map(function ($entry) {
                return array('date' => $entry['at'], 'note' => $entry['note']);
            }, array_reverse(get_post_meta($post->databaseId, CORRECTION, false)));
        },
    ));
    foreach (array('noaSponsored' => '_noa_sponsored', 'noaSponsorName' => '_noa_sponsor_name',
        'noaAiHelped' => '_noa_ai_helped') as $field => $key) {
        register_graphql_field('Post', $field, array(
            'type' => FIELDS[$key] === 'boolean' ? 'Boolean' : 'String',
            'resolve' => function ($post) use ($key) {
                $fields = disclosures($post->databaseId);
                return $key === '_noa_sponsor_name' && !$fields['_noa_sponsored'] ? null : $fields[$key];
            },
        ));
    }
});

add_action('enqueue_block_editor_assets', function () {
    if (get_current_screen()->post_type === 'post') {
        wp_enqueue_script('noa-editor', plugins_url('noa-editor.js', __FILE__),
            array('wp-plugins', 'wp-editor', 'wp-element', 'wp-components', 'wp-data', 'wp-api-fetch'), '2', true);
    }
});

// The classic editor submits the box with the draft. Publishing always
// requires a prior approval, even if the approval box was just checked.
function classic_fields($id) {
    if (!$id || !isset($_POST['noa_nonce']) || !wp_verify_nonce($_POST['noa_nonce'], "noa_review_$id")
        || !current_user_can('edit_post', $id) || (defined('DOING_AUTOSAVE') && DOING_AUTOSAVE)) {
        return null;
    }
    return array(
        '_noa_sponsored' => isset($_POST['noa_sponsored']),
        '_noa_sponsor_name' => sanitize_text_field(wp_unslash($_POST['noa_sponsor_name'] ?? '')),
        '_noa_ai_helped' => isset($_POST['noa_ai_helped']),
    );
}

add_action('add_meta_boxes_post', function () {
    add_meta_box('noa-newsroom', 'Newsroom', function ($post) {
        $fields = disclosures($post->ID);
        $state = review_state($post);
        wp_nonce_field("noa_review_$post->ID", 'noa_nonce');
        if (!$state['archive']) {
        ?>
        <p><label><input type="checkbox" name="noa_sponsored" <?php checked($fields['_noa_sponsored']); ?>> Sponsored</label></p>
        <p><label>Sponsor name <input class="widefat" name="noa_sponsor_name" value="<?php echo esc_attr($fields['_noa_sponsor_name']); ?>"></label></p>
        <p><label><input type="checkbox" name="noa_ai_helped" <?php checked($fields['_noa_ai_helped']); ?>> AI helped</label></p>
        <?php
        }
        if ($state['approved']) {
            echo '<p>Approved by ' . esc_html($state['approved']['name'] . ' · ' . $state['approved']['at']) . '</p>';
        } elseif ($post->post_status !== 'publish') {
            echo '<p>A sign-off editor must approve the saved draft before publication.</p>';
        }
        if ($post->post_status === 'publish') {
            echo '<p>Only a sign-off editor can correct this story. Updating records your approval.</p>';
            if ($state['canApprove']) {
                echo '<label>What changed? (Shown to readers)<textarea class="widefat" name="noa_correction" maxlength="280"></textarea></label>';
            }
        }
        if ($state['canApprove'] && !in_array($post->post_status, array('publish', 'future'), true)) {
            echo '<label><input type="checkbox" name="noa_approve"> Approve this version when saving the draft</label>';
        }
    }, 'post', 'side', 'high', array('__back_compat_meta_box' => true));
});

add_action('save_post_post', function ($id, $post) {
    $fields = classic_fields($id);
    if ($fields === null) {
        return;
    }
    if (!archived($id)) {
        foreach ($fields as $key => $value) {
            update_post_meta($id, $key, wp_slash($value));
        }
    }
    if (isset($_POST['noa_approve']) && can_approve($id)) {
        approve($post, review_state($post)['version']);
    }
}, 10, 2);

// Check both declared MIME and WordPress's filename mapping, including raw
// REST uploads (sideloads). Existing media and non-visual files are unaffected.
function require_real_media($file) {
    $detected = wp_check_filetype($file['name']);
    foreach (array($file['type'] ?? '', $detected['type']) as $type) {
        if (preg_match('~^(image|video)/~i', (string) $type)
            && (($_POST['noa_real_media'] ?? '') !== '1' || !current_user_can('upload_files'))) {
            $file['error'] = 'Confirm this is a real image or video. AI-generated news photos and footage are prohibited.';
            break;
        }
    }
    return $file;
}
add_filter('wp_handle_upload_prefilter', __NAMESPACE__ . '\\require_real_media');
add_filter('wp_handle_sideload_prefilter', __NAMESPACE__ . '\\require_real_media');

add_action('admin_enqueue_scripts', function () {
    if (current_user_can('upload_files')) {
        wp_enqueue_script('noa-uploads', plugins_url('noa-uploads.js', __FILE__),
            array('plupload', 'wp-api-fetch'), '1', true);
    }
});
foreach (array('plupload_init', 'plupload_default_settings') as $filter) {
    add_filter($filter, function ($settings) {
        $settings['filters']['noa_real_media'] = true;
        return $settings;
    });
}
add_action('pre-html-upload-ui', function () {
    echo '<p><label><input type="checkbox" name="noa_real_media" value="1"> I confirm this photo or video is real and was not generated by AI.</label></p>';
});
