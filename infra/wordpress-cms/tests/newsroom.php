<?php
// Run only in a disposable, local WordPress installation with the plugin installed.
$root = getenv('NOA_TEST_WP');
if (PHP_SAPI !== 'cli' || !$root) {
    exit(1);
}
$_SERVER['HTTP_HOST'] = '127.0.0.1';
$_SERVER['SERVER_PROTOCOL'] = 'HTTP/1.1';
$_SERVER['REQUEST_URI'] = '/';
require $root . '/wp-load.php';
if (wp_get_environment_type() !== 'local' || !defined('WP_HTTP_BLOCK_EXTERNAL') || !WP_HTTP_BLOCK_EXTERNAL) {
    throw new RuntimeException('Use an isolated local test installation with external HTTP blocked.');
}

function check_noa($condition, $message) {
    if (!$condition) {
        throw new RuntimeException($message);
    }
    echo "pass: $message\n";
}

function newsroom_request($path, $params, $expected = 200) {
    $request = new WP_REST_Request('POST', $path);
    $request->set_body_params($params);
    $response = rest_do_request($request);
    if ($response->get_status() !== $expected) {
        throw new RuntimeException($path . ' returned ' . $response->get_status() . ': ' . wp_json_encode($response->get_data()));
    }
    return $response->get_data();
}

function test_user($role) {
    $id = wp_insert_user(array(
        'user_login' => uniqid('noa_'), 'role' => $role,
        'user_pass' => wp_generate_password(), 'display_name' => "Test $role",
    ));
    if (is_wp_error($id)) {
        throw new RuntimeException($id->get_error_message());
    }
    return $id;
}

$author = test_user('author');
$ordinary = test_user('editor');
$admin = test_user('administrator');
check_noa(get_role('noa_sign_off_editor')->has_cap('publish_posts'), 'sign-off role is assignable and can publish');
$editor = test_user('noa_sign_off_editor');
wp_set_current_user($author);
$id = wp_insert_post(array('post_title' => 'A story', 'post_content' => 'Original', 'post_status' => 'publish'));
check_noa(get_post_status($id) === 'pending', 'unapproved direct publication falls back to pending');
wp_publish_post($id);
check_noa(get_post_status($id) === 'pending', 'direct core publish cannot leave an unapproved story live');
$post_path = "/wp/v2/posts/$id";
$approval_path = "/noa/v1/posts/$id/approve";
$publish = array('status' => 'publish');
newsroom_request($post_path, $publish, 409);
newsroom_request($post_path, array('status' => 'future', 'date' => gmdate('c', time() + 3600)), 409);
newsroom_request($approval_path, array('version' => 'forged'), 403);
check_noa(!get_post_meta($id, '_noa_editor_approval', true), 'author cannot publish, schedule or approve');

$draft = newsroom_request($post_path, array('meta' => array(
    '_noa_sponsored' => true, '_noa_ai_helped' => true, '_noa_editor_approval' => 'forged',
)));
check_noa(empty($draft['noaReview']['approved']) && !get_post_meta($id, '_noa_editor_approval', true), 'approval cannot be forged as REST metadata');
foreach (array($ordinary, $admin) as $unassigned) {
    wp_set_current_user($unassigned);
    newsroom_request($approval_path, array('version' => $draft['noaReview']['version']), 403);
    $_POST = array('noa_nonce' => wp_create_nonce("noa_review_$id"), 'noa_approve' => 'on',
        'noa_sponsored' => 'on', 'noa_ai_helped' => 'on', 'noa_sponsor_name' => 'Company');
    wp_update_post(array('ID' => $id));
    $_POST = array();
    check_noa(!get_post_meta($id, '_noa_editor_approval', true), 'unassigned editor or administrator cannot approve in either editor');
}
wp_set_current_user($editor);
$draft = newsroom_request($post_path, array('meta' => array('_noa_sponsor_name' => '')));
newsroom_request($approval_path, array('version' => $draft['noaReview']['version']), 400);
$updated = newsroom_request($post_path, array('meta' => array('_noa_sponsor_name' => '  Example <b>Co</b>  ')));
check_noa($updated['meta']['_noa_sponsor_name'] === 'Example Co' && $updated['meta']['_noa_ai_helped'], 'sponsor required and sanitized, AI flag preserved');
newsroom_request($approval_path, array('version' => $draft['noaReview']['version']), 409);
$record = newsroom_request($approval_path, array('version' => $updated['noaReview']['version']));
check_noa($record['editorId'] === $editor && $record['name'] === 'Test noa_sign_off_editor' && strtotime($record['at']) > time() - 60, 'saved version approved by authenticated editor at server time');
newsroom_request($post_path, $publish + array('meta' => array('_noa_ai_helped' => false)), 409);
newsroom_request($post_path, $publish + array('content' => 'Changed'), 409);
newsroom_request($post_path, $publish + array('featured_media' => 123), 409);
$changed = newsroom_request($post_path, array('content' => 'Changed'));
check_noa(!$changed['noaReview']['approved'], 'changes invalidate approval');
newsroom_request($post_path, $publish, 409);
newsroom_request($approval_path, array('version' => $changed['noaReview']['version']));
$published = newsroom_request($post_path, $publish);
check_noa($published['status'] === 'publish', 'approved post publishes');
$public = rest_do_request(new WP_REST_Request('GET', $post_path))->get_data();
check_noa(!isset($public['noaReview']), 'review identity stays out of public REST');

if (function_exists('graphql')) {
    $result = graphql(array('query' => '{ post(id: "' . $id . '", idType: DATABASE_ID) { noaSponsored noaSponsorName noaAiHelped } }'));
    check_noa($result['data']['post'] === array(
        'noaSponsored' => true, 'noaSponsorName' => 'Example Co', 'noaAiHelped' => true,
    ), 'WPGraphQL exposes the reader fields');
}

wp_set_current_user($author);
newsroom_request($post_path, array('content' => 'Unchecked rewrite'), 409);
newsroom_request($post_path, array('meta' => array('_noa_sponsored' => false)), 409);
check_noa(get_post($id)->post_content === 'Changed', 'author cannot replace approved copy or remove disclosure on a live story');
wp_set_current_user($ordinary);
$edit = array('content' => 'Reviewed correction', 'noaCorrection' => '  The <b>venue</b> was Mbabane.  ');
newsroom_request($post_path, $edit, 409);
wp_set_current_user($editor);
newsroom_request($post_path, array('content' => 'Missing note'), 409);
newsroom_request($post_path, array('content' => 'Empty note', 'noaCorrection' => ' <br> '), 409);
check_noa(get_post($id)->post_content === 'Changed' && !get_post_meta($id, '_noa_correction'),
    'only a sign-off editor with a nonempty description can change live copy');
$correction = newsroom_request($post_path, $edit);
$approval = $correction['noaReview']['approved'];
$notes = get_post_meta($id, '_noa_correction');
check_noa($approval['editorId'] === $editor && $approval['name'] === 'Test noa_sign_off_editor'
    && strtotime($approval['at']) > time() - 60 && $approval['version'] !== $published['noaReview']['version']
    && $notes[0]['at'] === $approval['at'] && $notes[0]['note'] === 'The venue was Mbabane.',
    'Update records sign-off and the sanitized public note together');
check_noa($correction['noaCorrection'] === '', 'the next correction starts with a blank note');
newsroom_request($post_path, array('content' => 'Second correction'), 409);
newsroom_request($post_path, array('comment_status' => 'closed', 'noaCorrection' => 'Unused'));
check_noa(count(get_post_meta($id, '_noa_correction')) === 1, 'non-copy changes do not generate corrections');

$_POST = array('noa_nonce' => wp_create_nonce("noa_review_$id"), 'noa_sponsored' => 'on',
    'noa_sponsor_name' => 'Example Co', 'noa_ai_helped' => 'on', 'noa_correction' => 'Corrected the date.');
wp_update_post(array('ID' => $id, 'post_title' => 'Corrected title'));
$_POST = array();
$notes = get_post_meta($id, '_noa_correction');
check_noa(count($notes) === 2 && $notes[1]['name'] === $approval['name'], 'classic editor appends a separate correction');
if (function_exists('graphql')) {
    $result = graphql(array('query' => '{ post(id: "' . $id . '", idType: DATABASE_ID) { noaCorrections { date note } } }'));
    check_noa($result['data']['post']['noaCorrections'] === array(
        array('date' => $notes[1]['at'], 'note' => 'Corrected the date.'),
        array('date' => $notes[0]['at'], 'note' => 'The venue was Mbabane.'),
    ), 'WPGraphQL returns dated corrections newest first');
}

$legacy = wp_insert_post(array('post_title' => 'Archive fixture', 'post_status' => 'draft'));
// Model a post already live before the plugin, only on the disposable database.
global $wpdb;
$wpdb->update($wpdb->posts, array('post_status' => 'publish'), array('ID' => $legacy));
clean_post_cache($legacy);
$legacy_path = "/wp/v2/posts/$legacy";
newsroom_request($legacy_path, array('comment_status' => 'closed'));
check_noa(!metadata_exists('post', $legacy, '_noa_editor_approval')
    && !metadata_exists('post', $legacy, '_noa_sponsored') && !metadata_exists('post', $legacy, '_noa_ai_helped'),
    'ordinary archive saves leave approvals and disclosures untouched');
$pulled = wp_insert_post(array('post_title' => 'Pulled archive fixture', 'post_status' => 'draft'));
$wpdb->update($wpdb->posts, array('post_status' => 'publish'), array('ID' => $pulled));
clean_post_cache($pulled);
$redraft = newsroom_request("/wp/v2/posts/$pulled", array('status' => 'draft'));
newsroom_request("/wp/v2/posts/$pulled", array('meta' => array('_noa_ai_helped' => true)), 409);
check_noa($redraft['noaReview']['archive'] && !get_post_meta($pulled, '_noa_ai_helped', true),
    'returning an archived story to draft cannot enable retrospective labels');
$fixed = newsroom_request($legacy_path, $edit);
check_noa($fixed['noaReview']['archive'] && !$fixed['meta']['_noa_sponsored'] && !$fixed['meta']['_noa_ai_helped'],
    'correcting an older article keeps both flags off');
foreach (array('_noa_sponsored', '_noa_ai_helped') as $flag) {
    newsroom_request($legacy_path, array('meta' => array($flag => true, '_noa_sponsor_name' => 'Example'),
        'noaCorrection' => 'Retrospective change'), 409);
    check_noa(!get_post_meta($legacy, $flag, true), "archive rejects retrospective $flag");
}

$self = wp_insert_post(array('post_title' => 'Own story', 'post_status' => 'draft'));
$self_path = "/wp/v2/posts/$self";
$own = newsroom_request($self_path, array('status' => 'draft'));
newsroom_request("/noa/v1/posts/$self/approve", array('version' => $own['noaReview']['version']));
check_noa((int) get_post($self)->post_author === $editor
    && get_post_meta($self, '_noa_editor_approval', true)['editorId'] === $editor, 'sign-off editors may approve their own stories');
$account = get_userdata($editor);
$account->set_role('editor');
wp_set_current_user($ordinary);
newsroom_request($self_path, $publish, 409);
newsroom_request($self_path, array('status' => 'future', 'date' => gmdate('c', time() + 3600)), 409);
check_noa(get_post_status($self) === 'draft', 'revoked sign-off role invalidates approval for publication and scheduling');
$account->set_role('noa_sign_off_editor');
wp_set_current_user($editor);

$scheduled_by_desk = newsroom_request($self_path, array('status' => 'future', 'date' => gmdate('c', time() + 3600)));
check_noa($scheduled_by_desk['status'] === 'future', 'approved version can be scheduled');
$account->set_role('editor');
wp_set_current_user(0);
do_action('publish_future_post', $self);
check_noa(get_post_status($self) === 'pending', 'cron rechecks sign-off assignment even without a logged-in user');
$account->set_role('noa_sign_off_editor');
wp_set_current_user($editor);

$scheduled = wp_insert_post(array('post_title' => 'Scheduled', 'post_status' => 'draft'));
$_POST = array('noa_nonce' => wp_create_nonce("noa_review_$scheduled"), 'noa_approve' => 'on', 'noa_ai_helped' => 'on');
wp_update_post(array('ID' => $scheduled, 'post_title' => 'Scheduled update'));
$_POST = array();
$future = gmdate('Y-m-d H:i:s', time() + 3600);
wp_update_post(array(
    'ID' => $scheduled, 'post_status' => 'future', 'edit_date' => true,
    'post_date_gmt' => $future, 'post_date' => get_date_from_gmt($future),
));
check_noa(get_post_status($scheduled) === 'future' && get_post_meta($scheduled, '_noa_ai_helped', true), 'classic editor can approve a draft and schedule it');
update_post_meta($scheduled, '_noa_ai_helped', false);
do_action('publish_future_post', $scheduled);
check_noa(get_post_status($scheduled) === 'pending', 'cron stops stale approval');

foreach (array('wp_handle_upload_prefilter', 'wp_handle_sideload_prefilter') as $hook) {
    foreach (array('picture.jpg', 'footage.mp4') as $name) {
        $file = array('name' => $name, 'type' => 'application/octet-stream');
        $_POST = array();
        check_noa(isset(apply_filters($hook, $file)['error']), "$hook rejects unconfirmed $name");
        $_POST['noa_real_media'] = '1';
        check_noa(!isset(apply_filters($hook, $file)['error']), "$hook accepts confirmed $name");
    }
    $_POST = array();
    check_noa(!isset(apply_filters($hook, array('name' => 'notes.pdf'))['error']), "$hook leaves documents alone");
}
